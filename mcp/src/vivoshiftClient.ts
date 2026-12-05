// Thin client for the Vivoshift REST API, bound to ONE person (from the environment).
// Every request carries that person's X-Person-Id; the API enforces roles again on its side.
import type { Person, Shift, SwapRequest, Role } from '../../shared/types';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class VivoshiftClient {
  constructor(
    private readonly apiUrl: string,
    readonly personId: string,
    private readonly fetchImpl: FetchLike = (input, init) => fetch(input, init),
  ) {}

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { 'X-Person-Id': this.personId, 'X-Timezone': 'UTC' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await this.fetchImpl(`${this.apiUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) throw new ApiError(res.status, data?.message ?? `Vivoshift API returned ${res.status}`);
    return data as T;
  }

  /** The configured person, re-read from the database on every call (never cached, never from arguments). */
  me = () => this.request<Person>('GET', `/people/${this.personId}`);
  people = () => this.request<Person[]>('GET', '/people');
  roles = () => this.request<Role[]>('GET', '/roles');
  shifts = (from: Date, to: Date) =>
    this.request<Shift[]>('GET', `/shifts?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`);
  swaps = () => this.request<SwapRequest[]>('GET', '/swaps');
  approveSwap = (id: string, message?: string) =>
    this.request<SwapRequest>('POST', `/swaps/${encodeURIComponent(id)}/decide`, { action: 'approve', message: message ?? null });
}
