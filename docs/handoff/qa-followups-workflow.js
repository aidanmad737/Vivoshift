export const meta = {
  name: 'vivoshift-qa-followups',
  description: 'Apply the remaining QA unfixed bugs and spec audit gaps in 5 disjoint zones, then adversarially review and repair each zone',
  phases: [
    { title: 'Fix', detail: 'one agent per file zone' },
    { title: 'Review', detail: 'adversarial review + repair of each zone' },
  ],
}

const REPO = '<ABSOLUTE PATH TO THE REPO>' // e.g. C:/Users/you/code/vivoshift — set before running
const SCRATCH = '<A SCRATCH/TEMP FOLDER>' // set before running

const COMMON = `
You are working in the Vivoshift repo at ${REPO} (Windows; use the Bash tool with POSIX syntax, forward-slash paths).
Stack: Vite + React 18 + TS client (src/), Hono API (server/, basePath /api), Drizzle on Postgres (PGlite locally), shared DTOs in shared/types.ts.
The product spec is the file ${REPO}/prompt (the app is branded "Vivoshift" though the spec says "Chapshift"). Where the spec gives exact copy/colors/rules, follow it exactly.
API contract: ${REPO}/API.md. Database rules: server/db/migrations/0001_db_enforcement.sql (exclusion constraint on overlapping shifts, swap status trigger, time-off trigger with set_config('vivoshift.override_conflicts','on',true)).

HARD RULES
- Only edit the files listed in YOUR ZONE below. Other agents are editing other files at the same time. If you believe a file outside your zone must change, do not edit it; report it in "outOfZone".
- Do NOT run git commands that change state (no commit, checkout, stash, reset, add). Read-only git (git diff, git status, git log) is fine.
- The user's dev server is running on ports 5173 (Vite) and 8787 (API) with the database in ${REPO}/.pglite. Do NOT stop it, do NOT open ./.pglite, do NOT run npm run db:seed / db:push against it.
- For browser checks, run your OWN isolated instance: API with  cd ${REPO} && DATABASE_URL=pglite:<your scratch dir>/db API_PORT=<port> npx tsx server/index.ts  (first create+seed that DB with DATABASE_URL=pglite:<dir>/db npx tsx server/db/push.ts && DATABASE_URL=pglite:<dir>/db npx tsx server/seed.ts), and Vite with  API_PORT=<port> WEB_PORT=<webport> npx vite --bypass-lock --port <webport> --strictPort . Drive it with headless Microsoft Edge over CDP (msedge is installed; e.g. "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless=new --remote-debugging-port=<cdpport> --user-data-dir=<scratch>/edge) using a small Node script with the global WebSocket/fetch (Node 26). Use the ports assigned to you below. Stop every process you start before finishing.
- Put scratch files under ${SCRATCH}/<your-zone-name>/ only.
- Before finishing run: cd ${REPO} && npx tsc --noEmit -p .   (must pass). If you touched server code also run the relevant tests (npm test runs tests/**/*.test.ts with node:test; npx tsx server/dev/tests/<name>.test.ts runs a smoke script).
- New automated tests go in ${REPO}/tests/app/<name>.test.ts using node:test + node:assert/strict, with the in-memory harness: import { setupTestApp } from '../../server/dev/testApp' (returns { app, db, call } where call(method, path, { personId, body, tz }) -> { status, body }). See tests/lab/helpers.ts for fixture patterns (you may import from '../lab/helpers').
- Keep changes minimal and consistent with the existing code style. No TODOs.
`

const ZONES = [
  {
    name: 'scheduler-commit',
    ports: 'API 8811, Vite 5191, CDP 9311',
    files: ['server/lib/scheduler.ts', 'server/routes/scheduler.ts', 'tests/app/scheduler-commit.test.ts (new)'],
    task: `Spec line ~827 (Lessons learned): "The auto-scheduler ignored existing shifts, and one overlap failed the whole batch. Treat existing shifts as busy and run the commit transactionally." Today POST /scheduler/commit (server/lib/scheduler.ts, the "Rule 1 re-check" block around lines 368-390) THROWS overlapError and aborts the WHOLE commit when any submitted assignment overlaps an existing shift (or another assignment for the same person). The client submits the assignments it got from an earlier preview, so data may have changed in between.
Fix: inside the same transaction, skip (do not insert) any assignment that would overlap an existing shift or an earlier kept assignment of the same person, insert all the rest atomically, and report each skipped one as a conflict string in the commit result, e.g. "{Day} {Mon D, YYYY} {HH:MM}-{HH:MM}: {Name} already has a shift at this time" (match the style of the existing conflict strings in 6.5 of the spec and in scheduler.ts; use the request timezone like the existing code). The database exclusion constraint must never be hit by a normal commit. Also check the QA concern: "The Auto Schedule commit returns conflicts recomputed against the database state before the commit, not the preview's list" — make sure the commit's returned conflicts include the skipped assignments and are otherwise sensible; keep the response shape compatible with shared/types.ts (do not edit shared/types.ts; if a type change is truly needed, report it in outOfZone). Notifications ("🗓 New Schedule Posted") must count only inserted shifts. If clearFirst is set, the clear happens first (existing behavior) and the re-check runs after it.
Add tests in tests/app/scheduler-commit.test.ts: (1) committing assignments where one overlaps an existing shift inserts the others and reports the skipped one, status 200/201 as the route already uses; (2) two submitted assignments for the same person that overlap each other -> first kept, second skipped; (3) nothing partially inserted on a genuine error (e.g. invalid payload still 400 with no inserts). Run npm test and npx tsx server/dev/tests/scheduler.test.ts (must still pass: 1765 checks).`,
  },
  {
    name: 'undo-tasks',
    ports: 'API 8812, Vite 5192, CDP 9312',
    files: ['shared/types.ts', 'server/routes/shifts.ts', 'src/schedule/undo.ts', 'API.md', 'tests/app/undo-tasks.test.ts (new)'],
    task: `QA found: "shared/types.ts UpdateShiftInput has no optional tasksDone, so undoing an Edit that changed a shift's role cannot restore the old task checklist. The server resets tasksDone to all false when roleId changes (spec rule 5), so done flags are lost after Undo."
Fix: add optional "tasksDone?: boolean[]" to UpdateShiftInput (document it as only honored together with silent, i.e. for Undo). In server/routes/shifts.ts PATCH /shifts/:id, when the request is silent (look at how silent is already passed for undo; DELETE uses ?silent=1 — find how PATCH does it) AND input.tasksDone is an array of booleans, apply it AFTER the role-change reset, fitted to the role's current task count (there is a fitTasks-like helper in server/lib/shifts/tasks.ts — reuse it, do not edit that file). Validate: non-boolean entries -> 400. Without silent, ignore tasksDone (or reject — choose ignore, and document in API.md). Then in src/schedule/undo.ts make the undo entry for an update store the previous tasksDone and send it back (with silent) when undoing an update that changed roleId. Also verify (audit item #9) that every undo API call uses silent so undo doesn't spam "Schedule Updated" notifications; if any does not, fix it within your files.
Update API.md's PATCH /shifts/:id row. Add tests in tests/app/undo-tasks.test.ts: change role (tasks reset), then silent PATCH back with old roleId + old tasksDone restores the flags exactly; non-silent PATCH with tasksDone does not set them; bad tasksDone -> 400. Run npm test and npx tsx server/dev/tests/core.test.ts and requests.test.ts.`,
  },
  {
    name: 'schedule-views',
    ports: 'API 8813, Vite 5193, CDP 9313',
    files: ['src/schedule/views/WeeklyView.tsx', 'src/schedule/views/DailyView.tsx', 'src/schedule/views/views.css', 'src/schedule/views/ScheduleDnd.tsx', 'src/schedule/views/DragPreview.tsx', 'src/schedule/views/layout.ts', 'src/schedule/views/ShiftBlock.tsx'],
    task: `Three spec gaps in the schedule views (read spec section 6.3 "Schedule", lines ~270-345 of ${REPO}/prompt, and src/schedule/ScheduleContext.ts for the shared context contract — do not edit ScheduleContext.ts):
1. Spec line ~329: "While dragging in Weekly, tint valid empty cells blue (#93C5FD at 70%). Tint cells red (#FCA5A5 at 60%) where the dragged person has approved time off." Today only the hovered valid cell is tinted blue (approved time-off red tint already works). Make every valid empty hour cell tint blue while a drag is in progress (valid = the cell is a legal drop for the dragged shift: not in approved time off of the dragged person; follow whatever validity logic the drop handler already uses, and keep the hovered/target cell visually distinct if it already is). Keep it cheap: compute once per drag start, not per mouse move.
2. Spec line ~280 (Daily view): "Clicking a card opens Day Detail for that date. If a shift is on the clipboard, clicking pastes instead." Audit found that clicking ON a shift block inside a Daily day card while a shift is on the clipboard does not paste (it opens/edits the block). When ctx.clipboard is set, a click anywhere on the day card — including on a block — must paste onto that day (use the same paste call the card click already uses), and must not open the edit modal. Without a clipboard, behavior is unchanged.
3. QA concern (Weekly "+N more"): "clusters keep 3 columns, so a whole merged block can be hidden inside '+N more' when early short shifts take the first columns. The badge also overlaps the third-column block." Fix the badge overlap (position the "+N more" badge so it never covers a visible block, e.g. reserve space or place it in the cluster's corner) and prefer keeping longer/merged blocks visible over short ones when choosing which go into "+N more", if this can be done locally in layout/WeeklyView without changing the context contract. If the hiding logic change is risky, at least fix the overlap and explain.
Verify all three in your isolated instance in the browser (Weekly drag: start a long-press drag with mouse events via CDP Input.dispatchMouseEvent and screenshot mid-drag; Daily: copy a shift via the context menu or Ctrl+C flow, then click a block in another day and confirm a new shift was created there via the API). Save screenshots in your scratch dir and list them.`,
  },
  {
    name: 'manager-pages',
    ports: 'API 8814, Vite 5194, CDP 9314',
    files: ['src/manager/SwapsPage.tsx', 'src/manager/TimeOffPage.tsx', 'src/manager/components/RoleModal.tsx', 'src/manager/PresetPage.tsx', 'src/manager/manager.css', 'src/components/shell/Sidebar.tsx', 'src/components/shell/shell.css'],
    task: `Spec gaps in manager pages and the sidebar:
1. Spec 6.6 (line ~458): Swap requests page sections are "Pending Requests (n)", then "Approved Requests (n)", then "Denied Requests (n)". Today the Approved/Denied section headers are hidden when empty. Always render all three section headers with their counts (including (0)); keep the existing pending empty state ("No Pending Shift Swap Requests" / "Employee shift swap requests awaiting your approval will appear here"); for empty Approved/Denied show a short muted line (e.g. "No approved requests" / "No denied requests") consistent with the page style.
2. Spec 6.7 (line ~482): manager Time Off sections "Pending Requests (n)", "Upcoming Approved Time Off (n)", "Past Approved (n)" (collapsed by default), "Denied Requests (n)". Today "Denied Requests (0)" is hidden when empty. Always show every section header with its count, with a muted empty line when empty (Past Approved stays collapsed by default).
3. Spec 6.9 Roles (lines ~520-528): "Show errors as toasts, never silently" and line ~828 "Always toast errors". RoleModal validation errors (e.g. empty name, duplicate name, invalid color) are shown inline only. Also show them as an error toast (keep the inline message too). Use the existing toast hook (src/components/ui/Toast.tsx — read it, do not edit it). Also fix the QA cosmetic: validation errors in RoleModal (and the Preset modal in PresetPage.tsx, if it has the same pattern) stay visible after the user fixes the field — clear the error when the related field changes.
4. Spec line ~232 and the design tokens (~789: "Secondary button: outline blue (#EFF6FF background, 1px blue border, blue text)"): the sidebar footer "Employee View" outline-blue button must have the #EFF6FF background (audit found it transparent/white). Fix in Sidebar.tsx / shell.css. Check the mobile "More" sheet's Employee View entry is unaffected.
5. QA cosmetic: the Roles card's 'N employees' text wraps to two lines for long role names on narrow cards. If the fix lives in manager.css (Roles page styles), make the count not wrap (e.g. white-space: nowrap with the name truncating with ellipsis). If the Roles page markup is in RolesPage.tsx (not in your zone), do CSS-only.
Verify in the browser with your isolated instance (desktop 1280px and mobile 375px screenshots of Swaps, Time Off, Roles modal validation toast, sidebar button). Save screenshots and list them.`,
  },
  {
    name: 'foundation-ui',
    ports: 'API 8815, Vite 5195, CDP 9315',
    files: ['src/components/ui/Modal.tsx', 'src/styles/global.css', 'src/lib/currentPerson.tsx', 'src/employee/DayDetailPage.tsx'],
    task: `Foundation UI items:
1. Spec line ~794: "Modal — Desktop: a centered card ... The header has an 18px semibold title and a Cancel/Done button. Mobile: a full-height slide-up sheet. Close on Escape." Today Modal.tsx renders an X icon button in the header. Replace it with a text button: "Cancel" by default; allow callers to request "Done" via a new optional prop (e.g. closeLabel?: 'Cancel' | 'Done'), defaulting to 'Cancel'. Style it as a plain text button in the header (blue text, no border) using global.css tokens. It must keep the same accessible behavior as the X (aria-label not needed if the text is visible; keyboard focusable; Escape still closes). Grep all usages of <Modal (rg "<Modal" src) and check none break; do NOT edit those callers (other agents own them) — if a caller has a footer that already has its own Cancel and the header Cancel would be confusing, list it in outOfZone with a suggestion instead.
2. QA concern: "Employee View is lost on a full page reload: it is in-memory React state in src/lib/currentPerson.tsx (useState(false))". Persist employeeView in sessionStorage (key like 'vivoshift_employee_view'), restore it on load only if the current person is a manager, and clear it whenever the selected person changes (setPersonId already resets it) or the person is not a manager. Note: last turn a fix was added there so the fallback person is only persisted when !peopleQ.isFetching — keep that intact.
3. QA concern: "Opening Day Detail with an invalid date (e.g. /shifts/day/2026-02-30) silently shows today and leaves the bad URL in place." In src/employee/DayDetailPage.tsx, when the date param is invalid (not a real calendar date, check strictly so 2026-02-30 is invalid), redirect (replace) to today's day URL instead of silently showing today. Check whether the manager route uses the same page component; only edit DayDetailPage.tsx.
Verify in the browser with your isolated instance: a modal shows "Cancel" text in the header and closes on click and on Escape (desktop 1280 and mobile 375 screenshots); Employee View survives a reload; an invalid day URL redirects. Save screenshots and list them.`,
  },
]

const FIX_SCHEMA = {
  type: 'object',
  properties: {
    zone: { type: 'string' },
    changes: { type: 'array', items: { type: 'string' }, description: 'file: what changed and why' },
    testsAdded: { type: 'array', items: { type: 'string' } },
    verification: { type: 'array', items: { type: 'string' }, description: 'commands/browser checks run and their results (PASS/FAIL with numbers)' },
    screenshots: { type: 'array', items: { type: 'string' } },
    notDone: { type: 'array', items: { type: 'string' }, description: 'anything in the task NOT done, with reason' },
    outOfZone: { type: 'array', items: { type: 'string' } },
  },
  required: ['zone', 'changes', 'verification', 'notDone', 'outOfZone'],
}

const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    zone: { type: 'string' },
    verdict: { type: 'string', enum: ['approved', 'approved-after-repair', 'problems-remain'] },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          file: { type: 'string' },
          issue: { type: 'string' },
          severity: { type: 'string', enum: ['bug', 'spec-mismatch', 'regression-risk', 'nit'] },
          status: { type: 'string', enum: ['repaired', 'left-as-is', 'refuted'] },
          detail: { type: 'string' },
        },
        required: ['file', 'issue', 'severity', 'status'],
      },
    },
    verification: { type: 'array', items: { type: 'string' } },
  },
  required: ['zone', 'verdict', 'findings', 'verification'],
}

const results = await pipeline(
  ZONES,
  (z) => agent(
    `${COMMON}\nYOUR ZONE: "${z.name}". Ports for your isolated instance: ${z.ports}.\nFiles you may edit: ${z.files.join(', ')}.\n\nTASK\n${z.task}\n\nReturn a structured report. Be precise about what you verified and how; never claim a check you did not run.`,
    { label: `fix:${z.name}`, phase: 'Fix', schema: FIX_SCHEMA },
  ),
  (fix, z) => agent(
    `${COMMON}\nYOUR ZONE: "${z.name}" (REVIEW). Ports for your isolated instance: ${z.ports}.\nFiles you may edit: ${z.files.join(', ')}.\n\nAnother engineer just implemented this task:\n---\n${z.task}\n---\nTheir report (treat claims as unverified):\n${JSON.stringify(fix, null, 2)}\n\nYou are an adversarial reviewer. Inspect the actual changes with  cd ${REPO} && git diff -- ${z.files.filter(f => !f.includes('(new)')).join(' ')}  and read any new files (${z.files.filter(f => f.includes('(new)')).map(f => f.replace(' (new)', '')).join(', ') || 'none'}). Try to break it: wrong spec reading, edge cases (timezones/DST, empty data, mobile 375px, keyboard), regressions in other callers, type holes, race conditions, missing tests, tests that pass vacuously. Re-run the verification yourself (typecheck, the relevant tests; for UI zones at least one browser check in your isolated instance). If you find a real problem inside your zone, REPAIR it (minimal edit) and re-verify. Mark findings you investigated but disproved as "refuted". Do not report style nits unless they violate the spec.`,
    { label: `review:${z.name}`, phase: 'Review', schema: REVIEW_SCHEMA },
  ).then((review) => ({ zone: z.name, fix, review })),
)
return results
