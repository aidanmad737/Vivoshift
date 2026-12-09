# Vivoshift

Staff scheduling for small hourly businesses. Managers build the weekly schedule on a drag-and-drop grid, manage people and roles, keep a weekly staffing template, auto-generate a week from it, and approve time-off and shift-swap requests. Employees see their shifts and the team schedule, tick off role tasks, request time off, set weekly unavailability, hand shifts to coworkers and chat.

There is no login. Use the **View as** dropdown (top of the sidebar, or the top bar on mobile) to switch between people. Managers get the Manager app; everyone else gets the Employee app.

## Run it

You need Node.js 22+ and a [Neon](https://neon.tech) Postgres database.

1. Copy `.env.example` to `.env` and set `DATABASE_URL` to your Neon connection string.
2. Run:

```bash
npm install
npm run db:push
npm run db:seed
npm run dev
```

3. Open http://localhost:5173.

`npm run dev` starts the API (Hono, port 8787, `tsx watch`) and the Vite dev server (port 5173) together. Vite proxies `/api` to the API.

### No Neon database yet?

Leave `DATABASE_URL` empty (or set it to `pglite:./.pglite`). The same commands then use an embedded Postgres ([PGlite](https://pglite.dev)) stored in `./.pglite`. This is handy for trying the app, but use Neon for anything real.

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | API + web app with hot reload |
| `npm run db:push` | Creates or updates the tables, then applies the database rules in `server/db/migrations/0001_db_enforcement.sql` (no overlapping shifts, the swap status machine, the time-off guard). Safe to re-run. |
| `npm run db:seed` / `db:seed:demo` | Wipes all data and loads the made-up "Demo Bistro" demo (11 fake people), then prints a demo manager and employee to "log in" as |
| `npm run typecheck` | `tsc --noEmit` over client, server and shared types |
| `npm run build` | Typecheck, then build the web app into `dist/` |
| `npm test` | Lab test suite (`tests/lab/`): database rules, API rules, MCP server, health check. In-memory Postgres; no setup |
| `npm run test:smoke` | Older end-to-end smoke scripts (`server/dev/tests/`) |
| `npm run mcp:http` / `mcp:stdio` | The MCP server; see [mcp/README.md](mcp/README.md) |

The seed builds shifts for the current week and next week in your machine's timezone. Set `SEED_TZ` (for example `SEED_TZ=America/Denver`) to seed for a different zone.

## Health check

`GET /api/health` returns `{ status, commit, commitShort, environment, database: { reachable, latencyMs, error }, checkedAt }`: HTTP 200 when the database answers, 503 when it does not. `commit` comes from Vercel's `VERCEL_GIT_COMMIT_SHA` and is `null` locally.

## CI

`.github/workflows/ci.yml` runs typecheck, `npm test`, the smoke tests and a web build on every pull request and every push to `main`.

## Layout

```
shared/types.ts      API payload types used by client and server
server/              Hono API (stateless; app.ts can be mounted as one serverless function)
  db/schema.ts       Drizzle schema
  routes/            One file per resource
  lib/               Conflict checks, notifications, time helpers, the auto-scheduler
  seed.ts            npm run db:seed
  db/migrations/     0000 schema, 0001 database-enforced rules (exclusion constraint, triggers)
api/index.ts         Vercel serverless entry for the API (not yet deployed)
mcp/                 MCP server (tools for Claude); see mcp/README.md
tests/lab/           npm test
src/                 React app (Vite)
  manager/           Manager app pages
  employee/          Employee app pages
  schedule/          The schedule screen (Daily, Grid, Weekly, Day Detail)
  chat/              Chat
  components/        Shell, UI kit
API.md               REST contract
DECISIONS.md         Why things are the way they are
docs/lab/            Lab evidence: test output, refusal messages, REPORT.md
```

## Notes

- All times are stored in UTC and shown in the browser's local time. The browser sends its timezone in `X-Timezone`, and weekly unavailability is checked in that zone.
- Data refreshes by polling (chat thread every 4s, lists and badges every 15s) and on window focus.
- Settings has JSON export/import for backup, and **Reset demo data** to reload the seed.
- Known issue: the overtime flag does not work yet. An employee over 40 hours in a week (for example 42 hours) shows no overtime flag anywhere, no warning when the shift is created, and nothing on the home page, schedule, or hours summary. The hours total itself is correct.
