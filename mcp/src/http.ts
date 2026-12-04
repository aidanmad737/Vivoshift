// Streamable HTTP transport, protected by a bearer token (MCP_BEARER_TOKEN).
// Run: npm run mcp:http   (see mcp/README.md)
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ConfigError, loadConfig, type McpConfig } from './config';
import { createMcpServer } from './server';
import { VivoshiftClient, type FetchLike } from './vivoshiftClient';

const MAX_BODY = 1_000_000;

/** Constant-time comparison of the presented bearer token against the configured one. */
export function bearerOk(header: string | undefined, expected: string): boolean {
  const m = /^Bearer\s+(.+)$/i.exec(header ?? '');
  if (!m) return false;
  const a = createHash('sha256').update(m[1].trim()).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...extra });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error('Request body too large');
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : undefined;
}

export function createHttpServer(config: McpConfig, fetchImpl?: FetchLike): Server {
  if (!config.bearerToken) throw new ConfigError('MCP_BEARER_TOKEN is required for the HTTP transport.');
  const token = config.bearerToken;

  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/mcp') return sendJson(res, 404, { error: 'not_found' });
    // Every request must carry the token; checked before anything else is read.
    if (!bearerOk(req.headers.authorization, token)) {
      return sendJson(res, 401, { error: 'unauthorized', message: 'Missing or invalid bearer token.' }, {
        'WWW-Authenticate': 'Bearer realm="vivoshift-mcp"',
      });
    }
    if (req.method !== 'POST') {
      // Stateless server: no server-initiated streams or sessions to resume or delete.
      return sendJson(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null }, { Allow: 'POST' });
    }
    try {
      const body = await readJson(req);
      // Stateless: a fresh server + transport per request, always bound to the configured person.
      const server = createMcpServer(new VivoshiftClient(config.apiUrl, config.personId, fetchImpl));
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: err instanceof Error ? err.message : 'Bad request' }, id: null });
      }
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const config = loadConfig(process.env, { requireBearer: true });
    const server = createHttpServer(config);
    server.listen(config.port, config.host, () => {
      console.error(`[vivoshift-mcp] listening on http://${config.host}:${config.port}/mcp`);
      console.error(`[vivoshift-mcp] acting as person ${config.personId} via ${config.apiUrl}`);
    });
  } catch (e) {
    console.error(`[vivoshift-mcp] ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
