// Step 4: GET /api/health reports status, the deployed commit (Vercel env) and whether the DB answers.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { setup, type TestCtx } from './helpers';

let t: TestCtx;
before(async () => {
  t = await setup();
});

type Health = {
  status: string;
  commit: string | null;
  commitShort: string | null;
  environment: string;
  database: { reachable: boolean; latencyMs: number | null; error: string | null };
  checkedAt: string;
};

test('health: 200 with status ok and database reachable, no identity needed', async () => {
  delete process.env.VERCEL_GIT_COMMIT_SHA;
  delete process.env.VERCEL_ENV;
  const r = await t.call<Health>('GET', '/health');
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'ok');
  assert.equal(r.body.database.reachable, true);
  assert.equal(r.body.commit, null); // not on Vercel
  assert.equal(r.body.environment, 'local');
  assert.ok(!Number.isNaN(Date.parse(r.body.checkedAt)));
});

test('health: reports the commit SHA from VERCEL_GIT_COMMIT_SHA', async () => {
  process.env.VERCEL_GIT_COMMIT_SHA = '0123456789abcdef0123456789abcdef01234567';
  process.env.VERCEL_ENV = 'preview';
  try {
    const r = await t.call<Health>('GET', '/health');
    assert.equal(r.body.commit, '0123456789abcdef0123456789abcdef01234567');
    assert.equal(r.body.commitShort, '0123456');
    assert.equal(r.body.environment, 'preview');
  } finally {
    delete process.env.VERCEL_GIT_COMMIT_SHA;
    delete process.env.VERCEL_ENV;
  }
});

test('health: 503 with database reachable=false when the database is down', async () => {
  // Simulate an outage by closing the database connection (last test in this file).
  await (t.db as unknown as { $client: { close: () => Promise<void> } }).$client.close();
  const r = await t.call<Health>('GET', '/health');
  assert.equal(r.status, 503);
  assert.equal(r.body.status, 'degraded');
  assert.equal(r.body.database.reachable, false);
  assert.equal(r.body.database.error, 'connection failed'); // no internal details leaked
});
