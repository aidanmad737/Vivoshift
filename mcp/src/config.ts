// Configuration comes ONLY from environment variables, never from tool arguments or the model.
//   VIVOSHIFT_API_URL    base URL of the Vivoshift API      (default http://localhost:8787/api)
//   VIVOSHIFT_PERSON_ID  the ONE person this server acts as (required)
//   MCP_BEARER_TOKEN     token every HTTP request must send (required for the HTTP transport, >= 24 chars)
//   MCP_HOST / MCP_PORT  where the HTTP transport listens  (default 127.0.0.1:8788)

export interface McpConfig {
  apiUrl: string;
  personId: string;
  bearerToken: string | null;
  host: string;
  port: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MIN_TOKEN_LENGTH = 24;

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv, opts: { requireBearer: boolean }): McpConfig {
  const apiUrl = (env.VIVOSHIFT_API_URL || 'http://localhost:8787/api').replace(/\/+$/, '');
  const personId = (env.VIVOSHIFT_PERSON_ID ?? '').trim();
  if (!UUID.test(personId)) {
    throw new ConfigError('VIVOSHIFT_PERSON_ID must be set to the id (UUID) of the person this server acts as.');
  }
  const token = (env.MCP_BEARER_TOKEN ?? '').trim();
  if (opts.requireBearer && token.length < MIN_TOKEN_LENGTH) {
    throw new ConfigError(
      `MCP_BEARER_TOKEN must be set (at least ${MIN_TOKEN_LENGTH} characters) before the HTTP server will start. ` +
        `Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`,
    );
  }
  const port = Number(env.MCP_PORT || 8788);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError('MCP_PORT must be a port number.');
  return { apiUrl, personId, bearerToken: token || null, host: env.MCP_HOST || '127.0.0.1', port };
}
