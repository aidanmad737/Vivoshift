# Decisions

Short records of choices that shape the codebase. Each has a "revisit if" line.

## Context that constrains everything below

- **Stack:** Vite + React client, Hono API (`server/`), Drizzle ORM on Postgres. Production target is Neon. Local dev and tests use PGlite, which is real Postgres compiled to WebAssembly. There is no Supabase, no Expo and no RLS in this codebase.
- **No login, by spec.** Identity is the `X-Person-Id` header chosen in the "View as" switcher. The API trusts that header and enforces roles server-side (`server/lib/http.ts` `manager(c)` → 403). The database has a single application connection, so it cannot tell users apart.
- **Single organization, by spec.** "Multiple organizations" is out of scope, so there is no business A / business B boundary to enforce.

## Testing: `node:test` + `tsx` against embedded Postgres (PGlite)

- **Choice:** the lab suite lives in `tests/lab/*.test.ts` and runs with Node's built-in test runner through `tsx` (`npm test`). Each test file gets a fresh in-memory PGlite, applies every SQL file in `server/db/migrations/` in order, and calls the real Hono app in-process (`server/dev/testApp.ts`). Database rules are tested with direct SQL that bypasses the API. API rules are tested with HTTP requests carrying `X-Person-Id`.
- **Why:** no new dependencies and no Docker, and it runs the same in CI as on a laptop. Tests run against the real migration SQL, so a constraint that isn't in a migration can't pass by accident.
- **Older smoke tests:** `npm run test:smoke` runs the scripts in `server/dev/tests/` (about 2,000 assertions written during the build).
- **Revisit if:** the suite needs watch mode, coverage, snapshots or parallel workers (then move to Vitest); a migration uses something PGlite can't run (then run CI against a `postgres` service container or a Neon branch); or real authentication is added (then test as distinct Postgres roles or JWT users).
