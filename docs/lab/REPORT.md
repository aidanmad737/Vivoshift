# Lab report: Vivoshift

The lab was written for a Supabase/Expo app. It was adapted to this codebase, which is the source of truth: a Vite + React client, a Hono API, and Drizzle on Postgres (Neon in production, PGlite locally and in tests). The codebase has no login, by its spec: identity is the `X-Person-Id` header from the "View as" switcher. It also has a single organization. So "RLS" and "business A vs. B" were adapted, as noted below. Everything was done locally; no production Supabase, Neon or Vercel settings were touched. All data is made up.

Branches, one per step: `lab/step-1-tests`, `lab/step-2-db-enforcement`, `lab/step-3-mcp`, `lab/step-4-ship`. They are stacked: each branch starts from the one before it.

## Step 0: audit, before any change

| Question | Finding before the lab |
|---|---|
| 1. Does the database refuse overlapping shifts? | No. Only the API checked, so a race or a direct SQL write could create an overlap. |
| 2. Manager-only actions: enforced in the DB or only the UI? | In the API (`manager(c)` → 403), not only the UI. There is no RLS because there is no auth. |
| 3. Does the DB stop a swap from moving a shift before accept + approve? | No. The API moved the shift itself; the database accepted any status and any owner change. |
| 4. Can a manager submit time off, unavailability or a swap? | Yes, all three, by the codebase's spec. |
| 5. Health check, tests, CI? | `/api/health` returned only `{ok:true}`. There were smoke scripts but no test runner and no CI. |
| 6. Open-shift posting, overtime warning at approval? | Neither is built. See Step 5. |

## Step 1: tests first

- **Tool:** `node:test` through `tsx`, against in-memory Postgres (PGlite) with the real migration SQL applied. The choice and its "revisit if" are in `DECISIONS.md`. Run with `npm test`.
- One test or more per "Done means" line, in `tests/lab/1-*` … `8-*` (names below).
- **Before the fix:** 66 tests, 55 pass, **10 fail**, 1 skipped. Output: `docs/lab/tests-failing.txt`. The 10 failures were exactly the database-level checks:
  - database refuses an overlapping shift for the same person (direct INSERT, no API)
  - database refuses an overlapping UPDATE that moves a shift onto another
  - database refuses skipping the coworker step (employee_pending -> approved)
  - database refuses creating a swap that is already approved
  - database reassigns the shift itself when a pending swap is approved (trigger), and only then
  - database: a denied swap leaves the shift unchanged and cannot be re-approved
  - database refuses a swap request for a shift that has ended (direct INSERT)
  - database refuses deleting a swap that is approved (direct DELETE)
  - database refuses deleting a swap that is denied (direct DELETE)
  - database refuses a shift inside approved time off without an override (direct INSERT)

## Step 2: close the gaps in the database

`server/db/migrations/0001_db_enforcement.sql`, applied by `npm run db:push` (now `server/db/push.ts`):

- **`shifts_no_overlap`:** an exclusion constraint, `EXCLUDE USING gist (person_id WITH =, shift_period(start_time, duration_hours) WITH &&)`.
- **`shifts_time_off_guard`:** a trigger that refuses a shift inside approved time off unless the manager's override flag is set for the transaction.
- **`swap_requests_state_machine`:** a trigger that allows only `employee_pending` (requested) → `pending` (coworker accepted) → `approved` | `denied`. **The trigger itself reassigns the shift, and only on approval.** The API no longer moves the shift for a swap. New requests must come from the shift's owner, for a shift that hasn't ended.
- **`swap_requests_delete_guard`:** decided requests can't be cancelled or deleted.
- App changes needed to work with the database rules:
  - The swap approval in `server/routes/swaps.ts` now updates only the status and lets the trigger move the shift.
  - The Postgres error codes are mapped to HTTP responses in `server/app.ts`.
  - The seed sets a simulated clock flag and goes through pending → approved.
  - JSON import sets a restore flag.
- **After the fix:** 66 tests, 65 pass, 0 fail, 1 skipped. Output: `docs/lab/tests-passing.txt`. The smoke scripts (about 2,050 checks) also pass.

**Exact overlap refusal from Postgres** (`docs/lab/overlap-refusal.txt`):

```
SQLSTATE: 23P01
ERROR:    conflicting key value violates exclusion constraint "shifts_no_overlap"
DETAIL:   Key (person_id, shift_period(start_time, duration_hours))=(<person>, ["2030-01-07 20:00:00+00","2030-01-08 00:00:00+00")) conflicts with existing key (person_id, shift_period(start_time, duration_hours))=(<person>, ["2030-01-07 15:00:00+00","2030-01-07 23:00:00+00")).
```

Through the API, the same refusal comes back as `409 {"error":"overlap","message":"This person is already scheduled during this time."}`.

The other refusal messages the database raises:

| Code | Message |
|---|---|
| `VSTOF` | `<name> has approved time off during this shift.` |
| `VSPST` | `This shift has already ended.` |
| `VSSWP` | `Invalid swap status change: employee_pending -> approved.` · `A new swap request must start as employee_pending or pending, not approved.` · `A swap request that was approved cannot be cancelled or deleted.` · `Only the person who owns the shift can offer it for a swap.` |
| API, manager-only routes | `403 {"error":"forbidden","message":"Only managers can do this."}` |

## Step 3: MCP server (`mcp/`)

- TypeScript, official SDK `@modelcontextprotocol/sdk` 1.32. Tools:
  - `whoami`: any role
  - `list_shifts`: any role
  - `list_swap_requests`: any role
  - `approve_swap`: **manager only**
- **One server = one person:** the identity comes only from `VIVOSHIFT_PERSON_ID`. No tool takes a role or person argument. `approve_swap` reads the person's role from the database on every call, and the API checks it again (403).
- The HTTP transport requires `MCP_BEARER_TOKEN` (at least 24 characters, constant-time compare) and refuses to start without it. stdio is also offered for Claude Desktop.
- `mcp/README.md` covers how to run it, how to connect Claude Code and Claude Desktop, and which role may call each tool.
- **Refusal** (`docs/lab/mcp-refusal.txt`, over real HTTP with a real MCP client):

```
HTTP 401 {"error":"unauthorized","message":"Missing or invalid bearer token."}        <- no token
Refused: approve_swap is a manager-only tool. This MCP server acts as Riley Employee, who is an employee (role read from the Vivoshift database, not from the request). No change was made.
```

The same refusal comes back when the call adds `role: "manager", isManager: true` to the arguments. Afterwards the swap is still `pending` and the shift owner is unchanged.

## Step 4: ship basics

- **`GET /api/health`:**
  - Returns `{ status, commit, commitShort, environment, database: { reachable, latencyMs, error }, checkedAt }`. `commit` comes from `VERCEL_GIT_COMMIT_SHA`.
  - Status is 200 when the database answers and 503 when it doesn't.
  - Error text is generic, so no connection details leak.
- **Vercel:** the API is a Hono app, so it is served as one serverless function, `api/index.ts`, through `hono/vercel`. `vercel.json` rewrites `/api/*` to it and everything else to the SPA. Files only; nothing was deployed.
- **CI:** `.github/workflows/ci.yml` runs on every pull request and every push to `main`: `npm ci`, typecheck, `npm test`, the smoke tests and a Vite build. It needs no secrets; the database is in-memory.
- **Demo seed:**
  - `npm run db:seed` (alias `db:seed:demo`) loads "Demo Bistro": 11 made-up people (2 managers, 9 employees), `.test` emails, two weeks of shifts, time off, swaps and chat.
  - It then prints the demo "logins": manager **Alex Rivera**, employee **Sam Patel**, with their ids for the View as switcher or the MCP server.
- **`DECISIONS.md`:** new sections on testing/CI, database enforcement, the health check and the MCP server, plus open items. There were no `TODO`/`FIXME` markers in the code to clear. Monthly cost is not estimated.
- **Final run:** 77 tests, 76 pass, 0 fail, 1 skipped. Output: `docs/lab/tests-final.txt`. The run was also checked with `TZ=UTC` to match CI.

## Every test (`npm test`)

| File | Tests |
|---|---|
| `1-overlap` | database refuses an overlapping shift for the same person (direct INSERT, no API) · database refuses an overlapping UPDATE that moves a shift onto another · database allows back-to-back shifts for the same person · database allows the same hours for different people · API refuses an overlap with 409 and the spec message |
| `2-swap-lifecycle` | API: shift stays with the requester until the coworker accepts AND the manager approves · API: coworker declines -> shift unchanged · API: manager denies -> shift unchanged · database refuses skipping the coworker step (employee_pending -> approved) · database refuses creating a swap that is already approved · database reassigns the shift itself when a pending swap is approved (trigger), and only then · database: a denied swap leaves the shift unchanged and cannot be re-approved |
| `3-swap-past-shift` | API refuses offering a shift that has ended · database refuses a swap request for a shift that has ended (direct INSERT) · database still accepts a swap request for a future shift |
| `4-swap-cancel` | API: requester can cancel while employee_pending · API: requester can cancel while pending · API: requester cannot cancel once approved · database refuses deleting a swap that is approved (direct DELETE) · API: requester cannot cancel once denied · database refuses deleting a swap that is denied (direct DELETE) · API: only the requester can cancel · database: deleting a shift still cascades to its swap history |
| `5-time-off-unavailability` | API: shift during approved time off -> 409 time_off_conflict · API: manager override schedules it anyway · API: pending time off does not block · API: weekly unavailability -> 409 unavailability_conflict warning (in the browser timezone) · API: unavailability override schedules it anyway · database refuses a shift inside approved time off without an override (direct INSERT) · database accepts it when the transaction carries the manager override flag · database allows shifts next to (not inside) approved time off |
| `6-auto-scheduler` | preview lists unfillable slots and creates nothing · never assigns a role the person does not hold · commit succeeds · never gives one person two shifts in a day · never schedules during weekly unavailability or approved time off · never exceeds 40 hours in the week (existing shifts count) |
| `7-manager-only` | employee gets 403 for each of the 21 manager routes below · nothing changed after the refused attempts · a request with no identity gets 401 on manager routes · the same calls succeed for a manager (control) |
| `8-data-isolation` | business A cannot read business B shifts: **skipped, N/A** (single organization by design) · an employee only sees their own time-off requests · an employee only sees swaps they are part of · an employee cannot read a direct conversation they are not in · managers see everyone (control) |
| `9-mcp-server` | the MCP server lists its tools · an employee-keyed server can read shifts (any-role tool) · an employee-keyed server is refused on the manager-only tool (approve_swap) · claiming to be a manager in the tool arguments does not help · a coworker-keyed server is refused too (only the configured person counts) · a manager-keyed server can approve, and the database moves the shift · the HTTP server will not start without a bearer token · HTTP transport: requests without the right bearer token get 401 |
| `10-health` | health: 200 with status ok and database reachable, no identity needed · health: reports the commit SHA from VERCEL_GIT_COMMIT_SHA · health: 503 with database reachable=false when the database is down |

### After the lab: QA follow-ups (`tests/app/`, branch `fix/qa-followups`)

`npm test` now runs `tests/**/*.test.ts`, so it also picks up the app tests added with the QA follow-up fixes (details in `docs/HANDOFF.md`):

| File | Tests |
|---|---|
| `scheduler-commit` | an assignment overlapping a shift created after the preview is skipped; the rest are inserted · two submitted assignments of one person that overlap: the first is kept, the second skipped · every assignment overlapping -> 409 overlap, nothing inserted or notified · clearFirst clears the week before the re-check · a genuine error still fails the whole commit · clearFirst + every assignment skipped after the delete -> 409 and the clear is rolled back · a skipped assignment is reported against its own preset entry, even when two entries share role and time · an entry re-timed after the preview: its kept assignment still fills a twin entry with that exact slot |
| `undo-tasks` | a silent PATCH back with the old roleId + tasksDone restores the ticks · silent tasksDone is fitted to the new role's task count · a silent PATCH without a role change ignores tasksDone (rule 11) · a non-silent PATCH ignores tasksDone · bad tasksDone on a silent PATCH -> 400 and nothing changes |
| `weekly-overflow-layout` | the "+N more" capped layout (3 tests) |

**Run after the follow-ups:** 93 tests, 92 pass, 0 fail, 1 skipped (the N/A business A/B test). Output: `docs/handoff/tests-qa-followups.txt`. On a low-memory machine, if test files fail with `WebAssembly.Memory(): could not allocate memory`, add `--test-concurrency=2`: each file starts its own PGlite.

The 21 manager routes in `7-manager-only`:

- Shifts: POST /shifts, PATCH /shifts/:id, DELETE /shifts/:id, POST /shifts/bulk-delete, POST /shifts/clear-week
- Requests: POST /swaps/:id/decide, POST /time-off/:id/decide
- People: POST /people, PATCH /people/:id, POST /people/:id/promote, DELETE /people/:id, PUT /people/:id/roles
- Roles: POST /roles, PATCH /roles/1, DELETE /roles/1
- Scheduling: PUT /preset, POST /scheduler/preview, POST /scheduler/commit
- Organization: POST /org/reset, GET /org/export

## Step 5: not built; size only

**Open-shift posting: large, about 3–5 developer-days.**

- Today `shifts.person_id` is `NOT NULL`, and about 53 files read a shift's `personId` (16 in the schedule views alone).
- It needs:
  - a nullable owner, or a separate `open_shifts` table, which is safer;
  - a claim endpoint where the first claim wins, enforced in the database the same way swaps are;
  - an optional manager approval for claims;
  - eligibility by role;
  - "Open shift" notifications;
  - an Open Shifts list for employees;
  - an "Open" row or lane in all four schedule views, plus print and CSV;
  - the auto-scheduler posting unfilled slots as open shifts;
  - tests for each.

**Overtime warning at approval: small to medium, about 0.5–1 developer-day.**

- When a manager approves a swap (or a time-off change that frees hours), compute the receiving person's hours for that week, plus the shift.
- If the total goes over the 40-hour cap (`WEEKLY_HOUR_CAP`, already in `server/lib/scheduler.ts`), return it as a soft conflict that needs an override, using the pattern the API already has (409 + "Approve Anyway").
- It touches the swap decide and accept-and-approve routes, the two approve buttons (`src/manager/SwapsPage.tsx`, notification actions), and tests.

## Also fixed during the lab (from the QA pass; part of the baseline commit on `main`)

- Global CSS loads before feature styles. This was the root cause of several style overrides losing.
- "View as" no longer snaps back to the first manager after a reset or after creating a person.
- Role task duplicates are now ignored case-insensitively in the API.
- Mobile Day Detail lanes keep a readable width and scroll sideways.
- The Home tile icon now matches the navigation.

## Still unverified

- **CI on GitHub:** this folder had no git remote, so the workflow has never run on GitHub. The same commands pass locally, including under `TZ=UTC`.
- **The pull requests:** branches exist locally. Opening the PRs needs a GitHub repo, and each partner's reviewed, merged PR must be opened and reviewed by people.
- **Vercel:** `api/index.ts` and `vercel.json` were never deployed. Check on a preview deployment that `/api/health` returns the SHA and that the `/api/*` rewrite reaches Hono with the original path.
- **Neon:** `npm run db:push` with migration 0001 was only run against PGlite, not a real Neon database. The SQL is standard Postgres and needs `btree_gist`, which Neon supports.
- **Claude Desktop:** the stdio config and the `mcp-remote` bridge were not tried in the actual app. Claude Code over HTTP and stdio was not tried either; the tests use the SDK's own client.
- **Known gaps left as they are:**
  - The person id is the only credential, because there is no login.
  - There is no RLS.
  - A scheduler commit that hits a concurrent overlap aborts the whole commit instead of skipping that slot.
- **Monthly cost:** not estimated.
