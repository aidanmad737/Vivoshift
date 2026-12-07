// Prints what an employee-keyed MCP server answers when asked to run the manager-only tool.
// Everything is local and made up: in-memory Postgres, fake people, a random port on 127.0.0.1.
// Run: npx tsx mcp/scripts/refusal-demo.ts
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { setupTestApp } from '../../server/dev/testApp';
import { people, shifts, swapRequests } from '../../server/db/schema';
import { loadConfig } from '../src/config';
import { createHttpServer } from '../src/http';

const t = await setupTestApp();
const [mgr] = await t.db.insert(people).values({ name: 'Morgan Manager', email: 'morgan@example.test', isManager: true }).returning();
const [emp] = await t.db.insert(people).values({ name: 'Riley Employee', email: 'riley@example.test', isManager: false }).returning();
const [cow] = await t.db.insert(people).values({ name: 'Casey Coworker', email: 'casey@example.test', isManager: false }).returning();
const start = new Date(Date.now() + 10 * 86_400_000);
const [s] = await t.db.insert(shifts).values({ personId: emp.id, startTime: start, durationHours: '8' }).returning();
const [sw] = await t.db.insert(swapRequests).values({ shiftId: s.id, fromPersonId: emp.id, toPersonId: cow.id, status: 'pending' }).returning();

const TOKEN = 'demo-token-not-a-secret-0123456789';
const cfg = loadConfig({ VIVOSHIFT_PERSON_ID: emp.id, MCP_BEARER_TOKEN: TOKEN }, { requireBearer: true });
const http = createHttpServer(cfg, (url, init) => Promise.resolve(t.app.fetch(new Request(url, init))));
await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;

console.log('Server configured with VIVOSHIFT_PERSON_ID = Riley Employee (an employee) and MCP_BEARER_TOKEN set.\n');

console.log('1) HTTP request with no bearer token:');
const bare = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
console.log(`   HTTP ${bare.status} ${await bare.text()}\n`);

const client = new Client({ name: 'refusal-demo', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));

console.log('2) tools/call whoami (with the bearer token):');
console.log('   ' + ((await client.callTool({ name: 'whoami', arguments: {} })).content as { text: string }[])[0].text.replace(/\n\s*/g, ' ') + '\n');

console.log(`3) tools/call approve_swap { swapId: "${sw.id}" }:`);
const r1 = await client.callTool({ name: 'approve_swap', arguments: { swapId: sw.id } });
console.log(`   isError: ${r1.isError}`);
console.log(`   text:    ${(r1.content as { text: string }[])[0].text}\n`);

console.log('4) tools/call approve_swap with a claimed role { swapId, role: "manager", isManager: true }:');
const r2 = await client.callTool({ name: 'approve_swap', arguments: { swapId: sw.id, role: 'manager', isManager: true } });
console.log(`   isError: ${r2.isError}`);
console.log(`   text:    ${(r2.content as { text: string }[])[0].text}\n`);

const after = await t.call<{ id: string; status: string }[]>('GET', '/swaps', { personId: mgr.id });
const owner = (await t.call<{ personId: string }[]>('GET', `/shifts?from=${new Date(start.getTime() - 1).toISOString()}&to=${new Date(start.getTime() + 1).toISOString()}`, { personId: mgr.id })).body[0]?.personId;
console.log('5) Afterwards, read straight from the database:');
console.log(`   swap status: ${after.body.find((x) => x.id === sw.id)?.status}   shift owner: ${owner === emp.id ? 'Riley Employee (unchanged)' : owner}\n`);

console.log('6) Defense in depth: the Vivoshift API itself, called as the employee:');
const direct = await t.call('POST', `/swaps/${sw.id}/decide`, { personId: emp.id, body: { action: 'approve' } });
console.log(`   POST /api/swaps/:id/decide -> HTTP ${direct.status} ${JSON.stringify(direct.body)}`);

await client.close();
http.close();
