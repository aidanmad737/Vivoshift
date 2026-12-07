import { endFrom } from '../lib/time.js';
import { Hono } from 'hono';
import { getDb } from '../db/client.js';
import type {
  ConflictCheckInput,
  ConflictCheckResult,
  TimeOffConflict,
  UnavailabilityConflict,
} from '../../shared/types.js';
import { badRequest, body, isUuid, tz, type AppEnv } from '../lib/http.js';
import { findSoftConflicts } from '../lib/conflicts.js';

export const conflictsRoutes = new Hono<AppEnv>();

// POST /conflicts/check — warning panels in the Create/Edit modals (any person may call it).
conflictsRoutes.post('/check', async (c) => {
  const input = await body<ConflictCheckInput>(c);
  if (!input || !Array.isArray(input.personIds)) throw badRequest('personIds must be a list of person ids.');
  const personIds = [...new Set(input.personIds.filter((x) => isUuid(x)))];
  const start = typeof input.start === 'string' ? new Date(input.start) : null;
  if (!start || Number.isNaN(start.getTime())) throw badRequest('Invalid start time.');
  const hours = Number(input.durationHours);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 24) {
    throw badRequest('Shift duration must be more than 0 and at most 24 hours.');
  }
  const end = endFrom(start, hours);
  const includePending = input.includePending !== false;
  const all = await findSoftConflicts(getDb(), personIds, start, end, tz(c), { includePending });
  const timeOff = all.filter((x): x is TimeOffConflict => x.kind === 'time_off');
  const unavailability = all.filter((x): x is UnavailabilityConflict => x.kind === 'unavailability');
  const result: ConflictCheckResult = { timeOff, unavailability };
  return c.json(result);
});
