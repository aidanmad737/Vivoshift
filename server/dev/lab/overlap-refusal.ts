// Captures the exact Postgres error for an overlapping shift written straight to the database
// (no API in between). Run: npx tsx server/dev/lab/overlap-refusal.ts
import { setupTestApp } from '../testApp.js';

const { db } = await setupTestApp();
const client = (db as unknown as { $client: { query: (s: string, p?: unknown[]) => Promise<{ rows: any[] }> } }).$client;
const p = (await client.query(`insert into people (name, email, is_manager) values ('Test Person', 'test.person@example.test', false) returning id`)).rows[0].id;
const insert = `insert into shifts (person_id, start_time, duration_hours) values ($1, $2, $3)`;
await client.query(insert, [p, '2030-01-07T15:00:00Z', 8]); // 15:00-23:00 UTC
try {
  await client.query(insert, [p, '2030-01-07T20:00:00Z', 4]); // 20:00-24:00 UTC, overlaps
  console.log('UNEXPECTED: overlapping insert succeeded');
  process.exit(1);
} catch (e: any) {
  console.log(`SQL:      insert into shifts (person_id, start_time, duration_hours) values ('<person>', '2030-01-07T20:00:00Z', 4)`);
  console.log(`          (the same person already has 2030-01-07T15:00:00Z for 8 hours)`);
  console.log(`SQLSTATE: ${e.code}`);
  console.log(`ERROR:    ${e.message}`);
  if (e.detail) console.log(`DETAIL:   ${String(e.detail).replaceAll(p, "<person>")}`);
  if (e.constraint) console.log(`CONSTRAINT: ${e.constraint}`);
}
