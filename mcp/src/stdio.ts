// stdio transport, for clients that launch the server as a local child process (e.g. Claude Desktop).
// There is no network listener in this mode, so no bearer token is involved; the identity still comes
// only from VIVOSHIFT_PERSON_ID. Logs go to stderr because stdout carries the protocol.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config';
import { createMcpServer } from './server';
import { VivoshiftClient } from './vivoshiftClient';

try {
  const config = loadConfig(process.env, { requireBearer: false });
  const server = createMcpServer(new VivoshiftClient(config.apiUrl, config.personId));
  await server.connect(new StdioServerTransport());
  console.error(`[vivoshift-mcp] stdio server acting as person ${config.personId} via ${config.apiUrl}`);
} catch (e) {
  console.error(`[vivoshift-mcp] ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
