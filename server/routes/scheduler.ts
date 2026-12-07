import { Hono } from 'hono';
import { getDb } from '../db/client.js';
import type { SchedulerCommitInput, SchedulerPreviewInput } from '../../shared/types.js';
import { badRequest, body, manager, tz, type AppEnv } from '../lib/http.js';
import { commitScheduleTx, parseAssignments, parseWeekStart, previewSchedule } from '../lib/scheduler.js';

export const schedulerRoutes = new Hono<AppEnv>();

schedulerRoutes.post('/preview', async (c) => {
  manager(c);
  const input = await body<SchedulerPreviewInput>(c);
  const weekStart = parseWeekStart(input?.weekStart);
  const result = await previewSchedule(getDb(), weekStart, tz(c), input.clearFirst === true);
  return c.json(result);
});

schedulerRoutes.post('/commit', async (c) => {
  manager(c);
  const input = await body<SchedulerCommitInput>(c);
  const weekStart = parseWeekStart(input?.weekStart);
  if (input.clearFirst !== undefined && typeof input.clearFirst !== 'boolean') throw badRequest('clearFirst must be true or false.');
  const assignments = parseAssignments(input.assignments);
  const zone = tz(c);
  const result = await getDb().transaction((tx) =>
    commitScheduleTx(tx, { weekStart, clearFirst: input.clearFirst === true, assignments }, zone),
  );
  return c.json(result);
});
