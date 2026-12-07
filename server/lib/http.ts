import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Person, SoftConflict } from '../../shared/types.js';

export class HttpError extends Error {
  constructor(
    public status: ContentfulStatusCode,
    public code: string,
    message: string,
    public extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const badRequest = (message: string) => new HttpError(400, 'validation', message);
export const forbidden = (message = 'Only managers can do this.') => new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Not found') => new HttpError(404, 'not_found', message);
export const overlapError = (name: string) =>
  new HttpError(409, 'overlap', `${name} is already scheduled during this time.`);
export const softConflictError = (conflicts: SoftConflict[]) => {
  const hasTimeOff = conflicts.some((c) => c.kind === 'time_off');
  return new HttpError(
    409,
    hasTimeOff ? 'time_off_conflict' : 'unavailability_conflict',
    hasTimeOff ? 'This shift conflicts with approved time off.' : 'This shift conflicts with weekly unavailability.',
    { conflicts },
  );
};

export type AppEnv = {
  Variables: {
    person: Person | null;
    tz: string;
  };
};

/** Current person from X-Person-Id; throws 401-ish 400 if missing. */
export function me(c: Context<AppEnv>): Person {
  const p = c.get('person');
  if (!p) throw new HttpError(401, 'no_person', 'Choose a person in "View as" first.');
  return p;
}

/** Current person, who must be a manager. */
export function manager(c: Context<AppEnv>): Person {
  const p = me(c);
  if (!p.isManager) throw forbidden();
  return p;
}

/** IANA timezone sent by the browser in X-Timezone (defaults to UTC). */
export function tz(c: Context<AppEnv>): string {
  return c.get('tz');
}

export async function body<T>(c: Context<AppEnv>): Promise<T> {
  try {
    return (await c.req.json()) as T;
  } catch {
    throw badRequest('Invalid JSON body');
  }
}

export const isUuid = (s: unknown): s is string =>
  typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
