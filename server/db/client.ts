import { drizzle as drizzleNeon, type NeonDatabase } from 'drizzle-orm/neon-serverless';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { Pool, neonConfig } from '@neondatabase/serverless';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import ws from 'ws';
import * as schema from './schema.js';

export type Db = NeonDatabase<typeof schema>;
/** A db handle or an open transaction; both expose the same query builder. */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type DbOrTx = Db | Tx;

let instance: Db | null = null;

/**
 * DATABASE_URL = Neon connection string  -> Neon serverless Pool (WebSocket, supports transactions)
 * DATABASE_URL empty or "pglite:<dir>"    -> embedded PGlite (local dev / tests without Neon)
 */
export function getDb(): Db {
  if (instance) return instance;
  const url = process.env.DATABASE_URL ?? '';
  if (url === '' || url.startsWith('pglite:')) {
    const dir = url.replace(/^pglite:/, '') || './.pglite';
    // btree_gist backs the shifts_no_overlap exclusion constraint (migration 0001_db_enforcement).
    const client = new PGlite(dir, { extensions: { btree_gist } });
    // Same pg-core query builder; only the result HKT differs, so the cast is safe for our usage.
    instance = drizzlePglite(client, { schema }) as unknown as Db;
  } else {
    neonConfig.webSocketConstructor = ws;
    const pool = new Pool({ connectionString: url });
    instance = drizzleNeon(pool, { schema });
  }
  return instance;
}

export { schema };
