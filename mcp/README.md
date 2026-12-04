# Vivoshift MCP server

An [MCP](https://modelcontextprotocol.io) server, built with the official TypeScript SDK (`@modelcontextprotocol/sdk`), that lets Claude read the schedule and approve shift swaps in Vivoshift.

**One server = one person.** The server always acts as the single Vivoshift person set in `VIVOSHIFT_PERSON_ID`. No tool takes a role or a person as an argument. For the manager-only tool, the server reads that person's role from the database on every call, so nothing typed into a tool call and nothing the model claims can change who the server is or what it may do. The Vivoshift API then checks the role a second time and returns 403 for non-managers.

## Tools

| Tool | Who may call it | What it does |
|---|---|---|
| `whoami` | any role | Shows the configured person and their role (read from the database). |
| `list_shifts` | any role | Shifts for the whole team that start in a date range (`from` = YYYY-MM-DD, `days` = 1–31, default 7). Times are UTC. |
| `list_swap_requests` | any role (an employee sees only swaps they are part of) | Swap requests, optionally filtered by `status`. |
| `approve_swap` | **manager only** | Approves a swap that the coworker already accepted (status `pending`). The database trigger then moves the shift. An employee-keyed server gets: `Refused: approve_swap is a manager-only tool. This MCP server acts as <name>, who is an employee (role read from the Vivoshift database, not from the request). No change was made.` |

## Configuration (environment variables only)

| Variable | Required | Meaning |
|---|---|---|
| `VIVOSHIFT_PERSON_ID` | yes | The id (UUID) of the person the server acts as. `npm run db:seed` prints a demo manager and a demo employee id. |
| `VIVOSHIFT_API_URL` | no | Vivoshift API base URL. Default `http://localhost:8787/api`. |
| `MCP_BEARER_TOKEN` | yes, for HTTP | A secret that every HTTP request must send as `Authorization: Bearer <token>`. At least 24 characters. The HTTP server refuses to start without it. |
| `MCP_HOST`, `MCP_PORT` | no | Where the HTTP server listens. Default `127.0.0.1:8788` (this machine only). |

Make a token:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

You can put these in the repo's `.env`, which is git-ignored; both `mcp:*` scripts load it. Never commit a real token.

> **About the identity credential.** Vivoshift has no login, by design, so a person's id is the only credential there is: the web app's "View as" switcher works the same way. Treat `VIVOSHIFT_PERSON_ID` as a secret and give each person their own server. If real authentication is added later, swap the id for that user's token in `mcp/src/vivoshiftClient.ts`.

## Run it

1. Start Vivoshift: `npm run dev`. The API is at `http://localhost:8787/api`.
2. Pick an identity: run `npm run db:seed` and copy one of the printed ids. The seed **replaces all data** with the made-up Demo Bistro.
3. Start the MCP server:

   ```sh
   # HTTP (Streamable HTTP at http://127.0.0.1:8788/mcp, bearer token required)
   VIVOSHIFT_PERSON_ID=<id> MCP_BEARER_TOKEN=<token> npm run mcp:http

   # stdio (for clients that launch the server themselves; no network port, so no token)
   VIVOSHIFT_PERSON_ID=<id> npm run mcp:stdio
   ```

   In PowerShell, set the variables first: `$env:VIVOSHIFT_PERSON_ID="<id>"; $env:MCP_BEARER_TOKEN="<token>"; npm run mcp:http`.

## Connect Claude Code

HTTP, with the bearer token:

```sh
claude mcp add --transport http vivoshift http://127.0.0.1:8788/mcp --header "Authorization: Bearer <token>"
```

Or stdio: Claude Code starts the server itself. Run this from the repo root:

```sh
claude mcp add vivoshift --env VIVOSHIFT_PERSON_ID=<id> -- npx tsx mcp/src/stdio.ts
```

Check it with `/mcp` inside Claude Code, then ask, for example, "Which shifts are scheduled next Monday?"

## Connect Claude Desktop

Claude Desktop launches local servers over stdio. Edit `claude_desktop_config.json`: on Windows it is `%APPDATA%\Claude\claude_desktop_config.json`, on macOS `~/Library/Application Support/Claude/claude_desktop_config.json`.

```json
{
  "mcpServers": {
    "vivoshift": {
      "command": "npx",
      "args": ["tsx", "C:/path/to/VivoSync/mcp/src/stdio.ts"],
      "env": {
        "VIVOSHIFT_PERSON_ID": "<id>",
        "VIVOSHIFT_API_URL": "http://localhost:8787/api"
      }
    }
  }
}
```

Restart Claude Desktop afterwards. In stdio mode there is no network listener, so the bearer token does not apply. To go through the token-protected HTTP server instead, use a stdio-to-HTTP bridge such as `npx mcp-remote http://127.0.0.1:8788/mcp --header "Authorization: Bearer <token>"`. That bridge is a third-party package and has not been tested with this server.

## Tests

`npm test` includes `tests/lab/9-mcp-server.test.ts`, which checks:

- an employee-keyed server is refused on `approve_swap`, with nothing changed;
- claiming `role: "manager"` in the arguments does not help;
- a manager-keyed server can approve, and the database moves the shift;
- the HTTP server will not start without a token, and returns 401 without the right one.

`npx tsx mcp/scripts/refusal-demo.ts` prints the same refusal end to end, over real HTTP with a real MCP client. Its output is saved in [docs/lab/mcp-refusal.txt](../docs/lab/mcp-refusal.txt).

## Files

- `src/config.ts`: reads and validates the environment.
- `src/vivoshiftClient.ts`: the API client, bound to the one configured person.
- `src/server.ts`: the tools and the server-side role check.
- `src/http.ts`: the Streamable HTTP transport (stateless) with the bearer-token check.
- `src/stdio.ts`: the stdio transport.
