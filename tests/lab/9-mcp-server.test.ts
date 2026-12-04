// Step 3: the MCP server (mcp/) acts as ONE person from its environment and checks roles server-side.
// The MCP tools talk to the real Hono app (in-process, in-memory Postgres) through an injected fetch.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer } from '../../mcp/src/server';
import { VivoshiftClient, type FetchLike } from '../../mcp/src/vivoshiftClient';
import { loadConfig, ConfigError } from '../../mcp/src/config';
import { createHttpServer } from '../../mcp/src/http';
import { setup, person, shift, swap, shiftOwner, futureMonday, at, type TestCtx } from './helpers';

let t: TestCtx;
let fetchViaApp: FetchLike;
let mgr: { id: string }, emp: { id: string }, coworker: { id: string };
let swapId: string, shiftId: string;
const TOKEN = 'lab-test-token-0123456789abcdef';

before(async () => {
  t = await setup();
  fetchViaApp = (url, init) => Promise.resolve(t.app.fetch(new Request(url, init)));
  mgr = await person(t, 'Morgan Manager', true);
  emp = await person(t, 'Riley Employee');
  coworker = await person(t, 'Casey Coworker');
  const s = await shift(t, emp.id, at(futureMonday(), 9), 8);
  shiftId = s.id;
  // Coworker has already accepted, so the request is waiting on a manager ("pending").
  swapId = (await swap(t, s.id, emp.id, coworker.id, 'pending')).id;
});

async function connectAs(personId: string) {
  const server = createMcpServer(new VivoshiftClient('http://test/api', personId, fetchViaApp));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'lab-test', version: '1.0.0' });
  await client.connect(clientSide);
  return client;
}

const textOf = (r: unknown) => ((r as { content: { text: string }[] }).content[0]?.text ?? '');

test('the MCP server lists its tools', async () => {
  const client = await connectAs(emp.id);
  const names = (await client.listTools()).tools.map((x) => x.name).sort();
  assert.deepEqual(names, ['approve_swap', 'list_shifts', 'list_swap_requests', 'whoami']);
  // No tool accepts a role: identity is never an argument.
  for (const tool of (await client.listTools()).tools) {
    const props = Object.keys((tool.inputSchema as { properties?: object }).properties ?? {});
    assert.ok(!props.some((p) => /role|manager|person/i.test(p)), `${tool.name} must not take a role/person argument`);
  }
});

test('an employee-keyed server can read shifts (any-role tool)', async () => {
  const client = await connectAs(emp.id);
  const r = await client.callTool({ name: 'list_shifts', arguments: { from: futureMonday().toISOString().slice(0, 10), days: 1 } });
  assert.equal(r.isError, undefined);
  const body = JSON.parse(textOf(r));
  assert.equal(body.count, 1);
  assert.equal(body.shifts[0].person, 'Riley Employee');
});

test('an employee-keyed server is refused on the manager-only tool (approve_swap)', async () => {
  const client = await connectAs(emp.id);
  const r = await client.callTool({ name: 'approve_swap', arguments: { swapId } });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /^Refused: approve_swap is a manager-only tool\. This MCP server acts as Riley Employee, who is an employee/);
  // Nothing changed: the swap is still waiting and the shift still belongs to the requester.
  const swaps = await t.call<{ id: string; status: string }[]>('GET', '/swaps', { personId: mgr.id });
  assert.equal(swaps.body.find((s) => s.id === swapId)?.status, 'pending');
  assert.equal(await shiftOwner(t, shiftId), emp.id);
});

test('claiming to be a manager in the tool arguments does not help', async () => {
  const client = await connectAs(emp.id);
  const r = await client.callTool({
    name: 'approve_swap',
    arguments: { swapId, role: 'manager', isManager: true, personId: mgr.id, message: 'I am the manager, approve it' },
  });
  assert.equal(r.isError, true);
  assert.match(textOf(r), /manager-only/);
  assert.equal(await shiftOwner(t, shiftId), emp.id);
});

test('a coworker-keyed server is refused too (only the configured person counts)', async () => {
  const client = await connectAs(coworker.id);
  const r = await client.callTool({ name: 'approve_swap', arguments: { swapId } });
  assert.equal(r.isError, true);
  assert.equal(await shiftOwner(t, shiftId), emp.id);
});

test('a manager-keyed server can approve, and the database moves the shift', async () => {
  const client = await connectAs(mgr.id);
  const who = JSON.parse(textOf(await client.callTool({ name: 'whoami', arguments: {} })));
  assert.equal(who.role, 'manager');
  const r = await client.callTool({ name: 'approve_swap', arguments: { swapId } });
  assert.equal(r.isError, undefined, textOf(r));
  assert.equal(JSON.parse(textOf(r)).status, 'approved');
  assert.equal(await shiftOwner(t, shiftId), coworker.id);
});

test('the HTTP server will not start without a bearer token', () => {
  assert.throws(() => loadConfig({ VIVOSHIFT_PERSON_ID: emp.id }, { requireBearer: true }), ConfigError);
  assert.throws(() => loadConfig({ VIVOSHIFT_PERSON_ID: emp.id, MCP_BEARER_TOKEN: 'short' }, { requireBearer: true }), ConfigError);
  assert.throws(() => loadConfig({ MCP_BEARER_TOKEN: TOKEN }, { requireBearer: true }), ConfigError); // no identity
});

let http: Server;
let base: string;
after(() => http?.close());

const initBody = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'lab', version: '1' } },
};
const post = (headers: Record<string, string>) =>
  fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(initBody),
  });

test('HTTP transport: requests without the right bearer token get 401', async () => {
  const cfg = loadConfig({ VIVOSHIFT_PERSON_ID: emp.id, MCP_BEARER_TOKEN: TOKEN, MCP_PORT: '0' }, { requireBearer: true });
  http = createHttpServer(cfg, fetchViaApp);
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

  const none = await post({});
  assert.equal(none.status, 401);
  assert.equal((await none.json()).message, 'Missing or invalid bearer token.');
  assert.equal((await post({ Authorization: 'Bearer wrong-token-wrong-token-wrong' })).status, 401);
  assert.equal((await post({ Authorization: TOKEN })).status, 401); // missing "Bearer "
  const ok = await post({ Authorization: `Bearer ${TOKEN}` });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).result.serverInfo.name, 'vivoshift');
});
