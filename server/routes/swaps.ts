import { Hono, type Context } from 'hono';
import { and, desc, eq, inArray, ne, or } from 'drizzle-orm';
import { getDb, type DbOrTx } from '../db/client.js';
import { people, shifts, swapRequests } from '../db/schema.js';
import { assertNoOverlap, personName } from '../lib/conflicts.js';
import { badRequest, body, forbidden, isUuid, manager, me, notFound, tz, type AppEnv } from '../lib/http.js';
import { managerIds, notify } from '../lib/notify.js';
import { shiftEnd, toShift, type ShiftRow, type SwapRow } from '../lib/serialize.js';
import { fmt } from '../lib/time.js';
import { optionalText } from './timeOff.js';
import type {
  AcceptAndApproveInput,
  CreateSwapInput,
  DecideInput,
  OkResult,
  SwapRequest,
  SwapStatus,
} from '../../shared/types.js';

export const swapsRoutes = new Hono<AppEnv>();

const MAX_MESSAGE = 500;
const ACTIVE: SwapStatus[] = ['employee_pending', 'pending'];
const NOT_FOUND = 'Swap request not found';

const toSwap = (r: SwapRow, s: ShiftRow): SwapRequest => ({
  id: r.id,
  shiftId: r.shiftId,
  fromPersonId: r.fromPersonId,
  toPersonId: r.toPersonId,
  status: r.status,
  managerMessage: r.managerMessage,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
  shift: toShift(s),
});

/** Swap + its shift (the shift cascade-deletes its swaps, so an inner join is exact). */
async function loadSwap(db: DbOrTx, id: string): Promise<{ swap: SwapRow; shift: ShiftRow }> {
  if (!isUuid(id)) throw notFound(NOT_FOUND);
  const rows = await db
    .select({ swap: swapRequests, shift: shifts })
    .from(swapRequests)
    .innerJoin(shifts, eq(shifts.id, swapRequests.shiftId))
    .where(eq(swapRequests.id, id))
    .limit(1);
  if (!rows[0]) throw notFound(NOT_FOUND);
  return rows[0];
}

/** The shift must still belong to the requester (a manager may have reassigned it meanwhile). */
async function assertStillOwned(db: DbOrTx, swap: SwapRow, shift: ShiftRow) {
  if (shift.personId !== swap.fromPersonId) {
    const from = await personName(db, swap.fromPersonId);
    throw badRequest(`This shift is no longer assigned to ${from}, so the swap request is no longer valid.`);
  }
}

/** "(desc)" for the manager notification: the shift description, or its time range. */
function shiftDesc(shift: ShiftRow, zone: string): string {
  const d = shift.description?.trim();
  if (d) return d;
  return `${fmt.time(shift.startTime, zone)} - ${fmt.time(shiftEnd(shift), zone)}`;
}

/** Bodies may be omitted on action endpoints; treat a missing/invalid body as {}. */
async function optionalBody<T extends object>(c: Context<AppEnv>): Promise<Partial<T>> {
  const raw = await c.req.text();
  if (!raw.trim()) return {};
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' ? (v as Partial<T>) : {};
  } catch {
    throw badRequest('Invalid JSON body');
  }
}

/**
 * Rule 9 manager approval, inside a transaction: re-check the swap is still `pending`, re-check rule 1
 * for the new person (excluding this shift), reassign the shift, mark approved, and void any other
 * active requests for the same shift (they were offers from the previous owner).
 * Throws (rolling back) on any failure, leaving everything unchanged.
 */
async function approveInTx(
  tx: DbOrTx,
  swapId: string,
  message: string | null,
): Promise<{ swap: SwapRow; shift: ShiftRow }> {
  const { swap, shift } = await loadSwap(tx, swapId);
  if (swap.status !== 'pending') throw badRequest('Only requests waiting on a manager can be approved or denied');
  await assertStillOwned(tx, swap, shift);
  await assertNoOverlap(tx, swap.toPersonId, shift.startTime, shiftEnd(shift), [shift.id]);
  const now = new Date();
  // pending -> approved. The database trigger swap_requests_state_machine (migration 0001) reassigns
  // the shift to the target as part of this UPDATE; that is the ONLY path by which a swap moves a shift.
  const [approved] = await tx
    .update(swapRequests)
    .set({ status: 'approved', managerMessage: message, updatedAt: now })
    .where(and(eq(swapRequests.id, swap.id), eq(swapRequests.status, 'pending')))
    .returning();
  if (!approved) throw badRequest('Only requests waiting on a manager can be approved or denied');
  const [movedShift] = await tx.select().from(shifts).where(eq(shifts.id, shift.id)).limit(1);
  if (!movedShift || movedShift.personId !== swap.toPersonId) {
    throw badRequest('This shift changed while approving. Please try again.');
  }
  await tx
    .delete(swapRequests)
    .where(
      and(eq(swapRequests.shiftId, shift.id), inArray(swapRequests.status, ACTIVE), ne(swapRequests.id, swap.id)),
    );
  return { swap: approved, shift: movedShift };
}

async function notifyDecision(
  db: DbOrTx,
  recipients: string[],
  approved: boolean,
  shift: ShiftRow,
  message: string | null,
  zone: string,
) {
  await notify(db, recipients, {
    type: 'swap_decided',
    title: approved ? '✅ Shift Swap Approved' : '❌ Shift Swap Denied',
    body:
      `Your shift swap request (${fmt.dateTime(shift.startTime, zone)}) was ${approved ? 'approved' : 'denied'}` +
      (message ? `\nMessage: ${message}` : ''),
    link: '/swaps',
  });
}

// GET /swaps — managers: all; others: from or to self. Newest first.
swapsRoutes.get('/', async (c) => {
  const p = me(c);
  const db = getDb();
  const base = db
    .select({ swap: swapRequests, shift: shifts })
    .from(swapRequests)
    .innerJoin(shifts, eq(shifts.id, swapRequests.shiftId));
  const rows = p.isManager
    ? await base.orderBy(desc(swapRequests.createdAt))
    : await base
        .where(or(eq(swapRequests.fromPersonId, p.id), eq(swapRequests.toPersonId, p.id)))
        .orderBy(desc(swapRequests.createdAt));
  return c.json<SwapRequest[]>(rows.map((r) => toSwap(r.swap, r.shift)));
});

// POST /swaps — offer one of my shifts to one named coworker.
swapsRoutes.post('/', async (c) => {
  const p = me(c);
  const input = await body<CreateSwapInput>(c);
  const db = getDb();
  const zone = tz(c);

  if (!isUuid(input.shiftId)) throw badRequest('Please choose a shift to swap.');
  if (!isUuid(input.toPersonId)) throw badRequest('Please select an employee to swap to.');

  const shiftRows = await db.select().from(shifts).where(eq(shifts.id, input.shiftId)).limit(1);
  const shift = shiftRows[0];
  if (!shift) throw notFound('Shift not found');
  if (shift.personId !== p.id) throw forbidden('You can only request a swap for your own shifts.');
  if (shiftEnd(shift).getTime() <= Date.now()) throw badRequest('This shift has already ended.');
  if (input.toPersonId === p.id) throw badRequest('You cannot swap a shift with yourself.');

  const targetRows = await db.select().from(people).where(eq(people.id, input.toPersonId)).limit(1);
  const target = targetRows[0];
  if (!target) throw notFound('Employee not found');

  const dup = await db
    .select({ id: swapRequests.id })
    .from(swapRequests)
    .where(
      and(
        eq(swapRequests.shiftId, shift.id),
        eq(swapRequests.toPersonId, target.id),
        inArray(swapRequests.status, ACTIVE),
      ),
    )
    .limit(1);
  if (dup[0]) throw badRequest('You already have a pending swap request with this employee for this shift');

  const status: SwapStatus = target.isManager ? 'pending' : 'employee_pending';
  const [row] = await db
    .insert(swapRequests)
    .values({ shiftId: shift.id, fromPersonId: p.id, toPersonId: target.id, status })
    .returning();

  const when = fmt.dateTime(shift.startTime, zone);
  await notify(db, [target.id], {
    type: 'swap_requested',
    title: '🔄 Shift Swap Request',
    body: `${p.name} wants to give you their shift on ${when}`,
    link: '/swaps',
  });
  if (status === 'pending') {
    // Straight to the manager queue. The target manager already got the request above.
    const others = (await managerIds(db)).filter((id) => id !== target.id);
    await notify(db, others, {
      type: 'swap_accepted',
      title: '🔄 Swap Awaiting Approval',
      body: `${p.name} wants to swap their shift (${shiftDesc(shift, zone)}) on ${when} with ${target.name}`,
      link: '/swaps',
    });
  }

  return c.json<SwapRequest>(toSwap(row, shift), 201);
});

// POST /swaps/:id/accept — target only; first accept wins.
swapsRoutes.post('/:id/accept', async (c) => {
  const p = me(c);
  const db = getDb();
  const zone = tz(c);
  const { swap, shift } = await loadSwap(db, c.req.param('id'));
  if (swap.toPersonId !== p.id) throw forbidden('Only the employee this swap was sent to can accept it.');
  if (swap.status !== 'employee_pending') throw badRequest('This swap request is no longer waiting on you.');
  await assertStillOwned(db, swap, shift);
  if (shiftEnd(shift).getTime() <= Date.now()) throw badRequest('This shift has already ended.');

  const accepted = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(swapRequests)
      .set({ status: 'pending', updatedAt: new Date() })
      .where(and(eq(swapRequests.id, swap.id), eq(swapRequests.status, 'employee_pending')))
      .returning();
    if (!row) throw badRequest('This swap request is no longer waiting on you.');
    await tx
      .delete(swapRequests)
      .where(
        and(
          eq(swapRequests.shiftId, shift.id),
          eq(swapRequests.status, 'employee_pending'),
          ne(swapRequests.id, swap.id),
        ),
      );
    return row;
  });

  const fromName = await personName(db, swap.fromPersonId);
  const when = fmt.dateTime(shift.startTime, zone);
  await notify(db, [swap.fromPersonId], {
    type: 'swap_accepted',
    title: '🔄 Swap Awaiting Approval',
    body: `${p.name} accepted your shift on ${when}; waiting for manager approval`,
    link: '/swaps',
  });
  const mgrs = (await managerIds(db)).filter((id) => id !== swap.fromPersonId);
  await notify(db, mgrs, {
    type: 'swap_accepted',
    title: '🔄 Swap Awaiting Approval',
    body: `${fromName} wants to swap their shift (${shiftDesc(shift, zone)}) on ${when} with ${p.name}`,
    link: '/swaps',
  });

  return c.json<SwapRequest>(toSwap(accepted, shift));
});

// POST /swaps/:id/decline — target only; deletes the request.
swapsRoutes.post('/:id/decline', async (c) => {
  const p = me(c);
  const db = getDb();
  const zone = tz(c);
  const { swap, shift } = await loadSwap(db, c.req.param('id'));
  if (swap.toPersonId !== p.id) throw forbidden('Only the employee this swap was sent to can decline it.');
  if (swap.status !== 'employee_pending') throw badRequest('This swap request is no longer waiting on you.');
  await db.delete(swapRequests).where(eq(swapRequests.id, swap.id));
  await notify(db, [swap.fromPersonId], {
    type: 'swap_declined',
    title: 'Swap Declined',
    body: `${p.name} declined your swap request for ${fmt.dateTime(shift.startTime, zone)}`,
    link: '/swaps',
  });
  return c.json<OkResult>({ ok: true });
});

// POST /swaps/:id/cancel — requester only, while employee_pending or pending; deletes.
swapsRoutes.post('/:id/cancel', async (c) => {
  const p = me(c);
  const db = getDb();
  const { swap } = await loadSwap(db, c.req.param('id'));
  if (swap.fromPersonId !== p.id) throw forbidden('Only the employee who requested this swap can cancel it.');
  if (!ACTIVE.includes(swap.status)) throw badRequest('Only pending swap requests can be cancelled.');
  await db.delete(swapRequests).where(eq(swapRequests.id, swap.id));
  return c.json<OkResult>({ ok: true });
});

// POST /swaps/:id/decide (M) — pending only. Approve reassigns the shift in a transaction (rule 1).
swapsRoutes.post('/:id/decide', async (c) => {
  manager(c);
  const id = c.req.param('id');
  const input = await body<DecideInput>(c);
  if (input.action !== 'approve' && input.action !== 'deny') throw badRequest('Action must be "approve" or "deny"');
  const message = optionalText(input.message, MAX_MESSAGE, 'Message');
  const db = getDb();
  const zone = tz(c);

  const { swap, shift } = await loadSwap(db, id);
  if (swap.status !== 'pending') throw badRequest('Only requests waiting on a manager can be approved or denied');

  if (input.action === 'approve') {
    const result = await db.transaction((tx) => approveInTx(tx, swap.id, message));
    await notifyDecision(db, [result.swap.fromPersonId, result.swap.toPersonId], true, shift, message, zone);
    return c.json<SwapRequest>(toSwap(result.swap, result.shift));
  }

  const [denied] = await db
    .update(swapRequests)
    .set({ status: 'denied', managerMessage: message, updatedAt: new Date() })
    .where(and(eq(swapRequests.id, swap.id), eq(swapRequests.status, 'pending')))
    .returning();
  if (!denied) throw badRequest('Only requests waiting on a manager can be approved or denied');
  await notifyDecision(db, [denied.fromPersonId, denied.toPersonId], false, shift, message, zone);
  return c.json<SwapRequest>(toSwap(denied, shift));
});

// POST /swaps/:id/accept-and-approve (M) — a manager who is the target of an employee_pending request.
swapsRoutes.post('/:id/accept-and-approve', async (c) => {
  const p = manager(c);
  const input = await optionalBody<AcceptAndApproveInput>(c);
  const message = optionalText(input.message, MAX_MESSAGE, 'Message');
  const db = getDb();
  const zone = tz(c);

  const { swap, shift } = await loadSwap(db, c.req.param('id'));
  if (swap.toPersonId !== p.id) throw forbidden('Only the manager this swap was sent to can accept it.');
  if (swap.status !== 'employee_pending') throw badRequest('This swap request is no longer waiting on you.');

  const result = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(swapRequests)
      .set({ status: 'pending', updatedAt: new Date() })
      .where(and(eq(swapRequests.id, swap.id), eq(swapRequests.status, 'employee_pending')))
      .returning();
    if (!row) throw badRequest('This swap request is no longer waiting on you.');
    await tx
      .delete(swapRequests)
      .where(
        and(
          eq(swapRequests.shiftId, shift.id),
          eq(swapRequests.status, 'employee_pending'),
          ne(swapRequests.id, swap.id),
        ),
      );
    return approveInTx(tx, swap.id, message);
  });

  // The target is the approving manager, so only the requester needs to hear about it.
  await notifyDecision(db, [result.swap.fromPersonId], true, shift, message, zone);
  return c.json<SwapRequest>(toSwap(result.swap, result.shift));
});
