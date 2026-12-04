import type { ApiErrorBody, SoftConflict } from '../../shared/types';

export const PERSON_STORAGE_KEY = 'vivoshift_current_person';

/** Identity used for X-Person-Id. Set by CurrentPersonProvider (may differ from localStorage in Employee View). */
let headerPersonId: string | null = localStorage.getItem(PERSON_STORAGE_KEY);
export function setApiPersonId(id: string | null) {
  headerPersonId = id;
}
export function getApiPersonId() {
  return headerPersonId;
}

export const browserTimeZone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

export class ApiError extends Error {
  status: number;
  code: string;
  body: ApiErrorBody & { conflicts?: SoftConflict[] } & Record<string, unknown>;
  constructor(status: number, body: ApiErrorBody & Record<string, unknown>) {
    super(body.message || `Request failed (${status})`);
    this.status = status;
    this.code = body.error;
    this.body = body as ApiError['body'];
  }
  get isOverlap() {
    return this.status === 409 && this.code === 'overlap';
  }
  /** 409 time_off_conflict / unavailability_conflict: can be retried with overrideConflicts: true */
  get isSoftConflict() {
    return this.status === 409 && (this.code === 'time_off_conflict' || this.code === 'unavailability_conflict');
  }
  get conflicts(): SoftConflict[] {
    return this.body.conflicts ?? [];
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { 'X-Timezone': browserTimeZone };
  if (headerPersonId) headers['X-Person-Id'] = headerPersonId;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`/api${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: 'bad_response', message: text.slice(0, 200) };
    }
  }
  if (!res.ok) {
    const b = (data ?? {}) as Partial<ApiErrorBody> & Record<string, unknown>;
    throw new ApiError(res.status, { ...b, error: b.error ?? 'http_error', message: b.message ?? `Request failed (${res.status})` });
  }
  return data as T;
}

/** Typed fetch wrapper. Paths are relative to /api, e.g. api.get<Person[]>('/people'). */
export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  del: <T>(path: string, body?: unknown) => request<T>('DELETE', path, body),
};

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
