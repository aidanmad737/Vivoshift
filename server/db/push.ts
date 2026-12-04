// `npm run db:push`
//  - Neon / any real Postgres URL: `drizzle-kit push` creates/updates the tables from server/db/schema.ts.
//  - Embedded PGlite (DATABASE_URL empty or "pglite:..."): applies migration 0000 when the tables do not
//    exist yet. (drizzle-kit's PGlite driver mis-reads composite keys and unique constraints and would try
//    to drop and re-add them on every push, prompting interactively once tables hold data.)
// Then, for both: applies the hand-written enforcement migrations (0001_* and later: extension,
// exclusion constraint, triggers) that drizzle-kit cannot express. Every step is idempotent.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';
import { getDb } from './client.js';

const url = process.env.DATABASE_URL ?? '';
const embedded = url === '' || url.startsWith('pglite:');
const dir = join(dirname(fileURLToPath(import.meta.url)), 'migrations');
const sqlFiles = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

async function apply(file: string) {
  for (const stmt of readFileSync(join(dir, file), 'utf8').split('--> statement-breakpoint')) {
    if (stmt.replace(/--.*$/gm, '').trim()) await getDb().execute(sql.raw(stmt));
  }
  console.log(`[db:push] applied ${file}`);
}

if (embedded) {
  const r = await getDb().execute(sql`select to_regclass('public.people') is not null as exists`);
  const exists = (r.rows as { exists: boolean }[])[0]?.exists;
  if (exists) console.log('[db:push] tables already exist (embedded PGlite)');
  else for (const f of sqlFiles.filter((f) => f.startsWith('0000_'))) await apply(f);
} else {
  const r = spawnSync('npx drizzle-kit push', { stdio: 'inherit', shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
for (const f of sqlFiles.filter((f) => !f.startsWith('0000_'))) await apply(f);
console.log('[db:push] done');
process.exit(0);
