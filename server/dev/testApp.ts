// Test harness: an in-memory Postgres (PGlite) with the schema applied, plus a helper that
// calls the Hono app directly. Usage in a scratch script (run with `npx tsx path/to/script.ts`):
//   import { setupTestApp } from '<repo>/server/dev/testApp';
//   const { call, db } = await setupTestApp();
//   const res = await call('GET', '/people');            // -> { status, body }
//   await call('POST', '/roles', { personId, body: {...}, tz: 'America/Denver' });
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';

export async function setupTestApp() {
  process.env.DATABASE_URL = 'pglite:memory://';
  const { getDb } = await import('../db/client.js');
  const { app } = await import('../app.js');
  const db = getDb();
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
    for (const stmt of readFileSync(join(dir, f), 'utf8').split('--> statement-breakpoint')) {
      if (stmt.trim()) await db.execute(sql.raw(stmt));
    }
  }
  async function call<T = unknown>(
    method: string,
    path: string,
    opts: { personId?: string; body?: unknown; tz?: string } = {},
  ): Promise<{ status: number; body: T }> {
    const headers: Record<string, string> = { 'X-Timezone': opts.tz ?? 'America/New_York' };
    if (opts.personId) headers['X-Person-Id'] = opts.personId;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await app.fetch(
      new Request(`http://test/api${path}`, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      }),
    );
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as T };
  }
  return { app, db, call };
}
