# Decisions

Short records of choices that shape the codebase. Each has a "revisit if" line.

## Context that constrains everything below

- **Stack:** Vite + React client, Hono API (`server/`), Drizzle ORM on Postgres. Production target is Neon. Local dev and tests use PGlite, which is real Postgres compiled to WebAssembly. There is no Supabase, no Expo and no RLS in this codebase.
- **No login, by spec.** Identity is the `X-Person-Id` header chosen in the "View as" switcher. The API trusts that header and enforces roles server-side (`server/lib/http.ts` `manager(c)` → 403). The database has a single application connection, so it cannot tell users apart.
- **Single organization, by spec.** "Multiple organizations" is out of scope, so there is no business A / business B boundary to enforce.

## Testing and CI: `node:test` + `tsx` against embedded Postgres (PGlite), GitHub Actions

- **Choice:** the lab suite lives in `tests/lab/*.test.ts` and runs with Node's built-in test runner through `tsx` (`npm test`). Each test file gets a fresh in-memory PGlite, applies every SQL file in `server/db/migrations/` in order, and calls the real Hono app in-process (`server/dev/testApp.ts`). Database rules are tested with direct SQL that bypasses the API. API rules are tested with HTTP requests carrying `X-Person-Id`.
- **Why:** no new dependencies and no Docker, and it runs the same in CI as on a laptop. Tests run against the real migration SQL, so a constraint that isn't in a migration can't pass by accident.
- **Older smoke tests:** `npm run test:smoke` runs the scripts in `server/dev/tests/` (about 2,000 assertions written during the build).
- **Revisit if:** the suite needs watch mode, coverage, snapshots or parallel workers (then move to Vitest); a migration uses something PGlite can't run (then run CI against a `postgres` service container or a Neon branch); or real authentication is added (then test as distinct Postgres roles or JWT users).
- **CI:** `.github/workflows/ci.yml` runs on every pull request and every push to `main`: `npm ci`, typecheck, `npm test`, `npm run test:smoke`, and a Vite build, on Node 24, Ubuntu. It needs no secrets or services, because the database is in-memory PGlite. The whole suite also passed locally with `TZ=UTC` to match the CI runner. **Not yet run on GitHub:** this folder had no git remote when CI was added.

## Core rules are enforced in Postgres (`server/db/migrations/0001_db_enforcement.sql`)

- **Choice:** the API's checks stay, because they give friendly messages and soft-conflict prompts. The rules that must never be broken are also enforced by the database, so a bug, a race or a direct SQL write cannot get around them:
  - **No overlapping shifts for one person:** an exclusion constraint, `shifts_no_overlap`: `EXCLUDE USING gist (person_id WITH =, shift_period(start_time, duration_hours) WITH &&)`. It needs `btree_gist`. `shift_period()` is an `IMMUTABLE` function that builds a `[)` range, so back-to-back shifts are allowed. End time = start + duration rounded to the minute, the same rule the app uses. The exact refusal is saved in `docs/lab/overlap-refusal.txt`.
  - **Shift during approved time off:** a trigger raises `VSTOF` unless the transaction sets `vivoshift.override_conflicts = on`, which is the manager's "Schedule Anyway".
  - **Swap status machine:** a trigger on `swap_requests`. The lab's names map to the app's statuses like this: requested = `employee_pending`, accepted by the coworker = `pending`, then `approved` or `denied`. A new request must start as `employee_pending` or `pending`, belong to the shift's owner, and be for a shift that hasn't ended (`VSPST`). The only allowed changes are `employee_pending → pending → approved | denied`. **Only the move to `approved` reassigns the shift, and the trigger itself does it.** The API no longer updates `shifts.person_id` for swaps. Decided requests can't be deleted ("cancel" works only while pending). Deletes caused by removing a shift or person are still allowed.
  - Custom SQLSTATEs map to HTTP in `server/app.ts`: `23P01` → 409 overlap, `VSTOF` → 409 time-off conflict, `VSPST`/`VSSWP` → 400.
- **Escape hatches,** set per transaction with `set_config(..., true)`: `vivoshift.restore` for JSON import of history, and `vivoshift.now` for the seed's simulated clock.
- **No RLS:** there are no per-user database roles or JWTs; the app uses one connection and has no login. Who-may-do-what (manager-only actions, employees seeing only their own time off and swaps) is enforced in the API and tested over HTTP in `tests/lab/7-*` and `8-*`.
- **`npm run db:push`** is now `server/db/push.ts`. On Neon it runs `drizzle-kit push`, then applies every later SQL migration; with embedded PGlite it applies `0000` when the tables are missing. This replaced plain `drizzle-kit push`, which cannot create triggers or exclusion constraints, and whose PGlite driver misreads composite keys and asks to re-push.
- **Revisit if:** real authentication is added (then add RLS keyed on the user and test as separate roles); several organizations are added (then add `organization_id` to every table and include it in the exclusion constraint); or the numbered SQL files grow past a handful (then adopt `drizzle-kit migrate` with a journal).

## Health check: `GET /api/health`

- **Choice:** public, no identity needed. It returns `{ status: "ok" | "degraded", commit, commitShort, environment, database: { reachable, latencyMs, error }, checkedAt }`. The status is 200 when `select 1` answers within 3 s and 503 otherwise, so uptime monitors can use the status code alone. `commit` is `VERCEL_GIT_COMMIT_SHA` and `environment` is `VERCEL_ENV`; locally they are `null` and `"local"`. Error text is generic ("connection failed" / "timed out"), so connection strings and hostnames never leak.
- **Serving on Vercel:** the API is a Hono app, so it is served as one Vercel serverless function at `api/index.ts` using `hono/vercel`'s `handle`. `vercel.json` rewrites `/api/*` to that function, sends every other path to the SPA's `index.html`, and builds with `npm run build` into `dist/`. On Vercel, `DATABASE_URL` must be a real Neon URL, because PGlite can't persist in a serverless function. **Unverified:** nothing was deployed, and no Vercel or production settings were touched (lab rule: local only). Before relying on it, check on a preview deployment that `/api/health` returns 200 with the commit SHA, and that the rewrite passes the original `/api/...` path to Hono.
- **Revisit if:** health starts checking more than the database (queues, email), or monitors need a cheaper liveness probe that skips the database.

## MCP server (`mcp/`)

- **Choice:** a TypeScript server built on the official SDK (`@modelcontextprotocol/sdk` 1.32). It calls the Vivoshift REST API instead of the database, so every rule the API and database enforce still applies. It has two transports: Streamable HTTP (stateless, JSON responses), which requires a bearer token in `MCP_BEARER_TOKEN` (at least 24 characters, compared in constant time; the server won't start without it), and stdio for Claude Desktop, which has no network listener.
- **Identity:** one server = one person, `VIVOSHIFT_PERSON_ID`, set only from the environment. No tool has a role or person argument. `approve_swap` reads the configured person's role from the database on every call and refuses employees. The API then returns 403 again. Tests: `tests/lab/9-mcp-server.test.ts`; refusal text in `docs/lab/mcp-refusal.txt`.
- **Honest limit:** with no login in the app, the person id *is* the credential. Anyone who has it can act as that person, exactly like the web app's View as switcher. The bearer token protects the MCP endpoint, not the Vivoshift API behind it.
- **Revisit if:** the app gets real auth (then use per-user tokens instead of the id); the server is exposed beyond localhost (then use HTTPS and OAuth per the MCP authorization spec instead of a shared bearer token); or more write tools are added (then give each its own role check and test).

## Open items / still unverified

- No `TODO`/`FIXME` markers existed in the code when this lab started (the build spec forbade them), so there were none to clear.
- **Unverified:** CI on GitHub (no remote yet); `api/index.ts` and `vercel.json` on a real Vercel deployment; `npm run db:push` against a real Neon database (only tested against PGlite); connecting Claude Desktop through the third-party `mcp-remote` bridge.
- **Monthly cost:** not estimated. It depends on Neon and Vercel plans and usage that haven't been chosen or measured.
