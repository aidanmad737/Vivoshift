import { defineConfig } from 'drizzle-kit';
import { existsSync, readFileSync } from 'node:fs';

// Load .env without extra dependencies.
if (existsSync('.env')) {
  for (const line of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const url = process.env.DATABASE_URL ?? '';
const usePglite = url === '' || url.startsWith('pglite:');

export default usePglite
  ? defineConfig({
      dialect: 'postgresql',
      driver: 'pglite',
      schema: './server/db/schema.ts',
      dbCredentials: { url: url.replace(/^pglite:/, '') || './.pglite' },
    })
  : defineConfig({
      dialect: 'postgresql',
      schema: './server/db/schema.ts',
      dbCredentials: { url },
    });
