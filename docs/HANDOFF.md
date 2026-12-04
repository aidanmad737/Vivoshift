# Handoff: QA follow-up fixes (work in progress)

Written 2026-12-04, about 12:30, when work stopped on the work PC so it could continue at home. This file describes branch `fix/qa-followups`. The lab work (Steps 1–4) is finished and lives on its own branches; see `docs/lab/REPORT.md`.

## Where everything is

| Branch | State |
|---|---|
| `main` | The app baseline from before the lab. |
| `lab/step-1-tests` → `lab/step-2-db-enforcement` → `lab/step-3-mcp` → `lab/step-4-ship` | **Done and verified.** Stacked: each branch starts from the one before. One PR per step. |
| `fix/qa-followups`, based on `lab/step-4-ship` | **Work in progress (this file).** One WIP commit with the stopped agents' edits. |

The WIP commit compiles and passes everything that exists, as of 12:30:

- `npx tsc --noEmit`: passes.
- `npm test`: 89 tests, 88 pass, 0 fail, 1 skipped (the N/A "business A/B" test).
- Smoke tests: 95 / 120 / 74 / 1765 checks, all pass.
- `vite build`: passes.

But **no zone has been through review yet**, and two zones never finished their browser checks. Don't merge this branch until the "To finish" list below is done.

## Set up on another PC

```sh
git clone https://github.com/aidanmad737/vivoshift.git
cd vivoshift
git checkout fix/qa-followups
npm install
cp .env.example .env        # leave DATABASE_URL empty = embedded Postgres in ./.pglite
npm run db:push             # creates tables + database rules (migration 0001)
npm run db:seed             # made-up Demo Bistro; prints demo manager/employee ids
npm run dev                 # http://localhost:5173 (API on :8787)
npm test && npm run test:smoke
```

The local database (`./.pglite`) is not in git, so the home PC starts with fresh seed data.

## What the work was

These are the leftovers from the QA pass (run `wf_12440210-829`, all 6 testers finished) and from the spec audit. They were split across 5 agents, each owning different files, with an adversarial reviewer planned after each. The reviewer stage never ran to completion. The script is saved as [docs/handoff/qa-followups-workflow.js](handoff/qa-followups-workflow.js). It has the exact task text for every zone; change the `REPO` and `SCRATCH` paths at its top before reusing it.

## Status of each agent when stopped

### 1. scheduler-commit: fix written, tests pass, browser check not done, not reviewed

- **Task:** spec line ~827 says "one overlap failed the whole batch". `POST /scheduler/commit` should skip an assignment that overlaps an existing shift, or an earlier kept assignment for the same person, insert the rest in the same transaction, and report each skipped one as a conflict.
- **Files changed:** `server/lib/scheduler.ts` (+123 lines; commit section rewritten). New `tests/app/scheduler-commit.test.ts`.
- **Conflict text:** `{slot}: {Name} already has a shift at this time`.
- **Tests (all pass):**
  - an assignment overlapping a shift created after the preview is skipped; the rest are inserted
  - two submitted assignments for one person that overlap: the first is kept, the second skipped
  - every assignment overlapping → 409 overlap, nothing inserted or notified
  - `clearFirst` clears the week before the re-check
  - a genuine error still fails the whole commit: 400, nothing cleared, inserted or notified
- **Where it stopped:** it had just started its own copy of the app (API :8811, Vite :5191, Edge :9311) for a browser check of the Auto Schedule modal. It never reported.
- **To finish:**
  - Read the `git diff` of `server/lib/scheduler.ts` carefully.
  - Confirm the "🗓 New Schedule Posted" notification counts only inserted shifts.
  - Confirm `server/routes/scheduler.ts` didn't need changes.
  - Check in the browser that the Auto Schedule modal shows the skipped-assignment conflicts after commit.

### 2. undo-tasks: fix done and reported; review was in progress; one edit outside its files still needed

- **Task:** undoing an Edit that changed a shift's role lost the task checkmarks, because a role change resets `tasksDone` (rule 5).
- **Files changed:**
  - `shared/types.ts`: `UpdateShiftInput.tasksDone?: boolean[]`, honored only with `silent: true`.
  - `server/routes/shifts.ts`: on a silent PATCH, `tasksDone` is validated (400 if not booleans), then applied after the role reset with `fitTasks`.
  - `src/schedule/undo.ts`: sends the previous `tasksDone` back when undoing a role change.
  - `API.md`.
  - New `tests/app/undo-tasks.test.ts`, 4 tests, all pass.
- **Audit #9:** checked. Every undo API call already sends `silent`, so nothing needed changing.
- **Still needed (this is why it doesn't work in the browser yet):** in `src/schedule/modals/EditShiftModal.tsx`, inside `update()`, in the `if (roleId !== shift.roleId)` branch (around line 69), add `prev.tasksDone = shift.tasksDone;` next to `prev.roleId = shift.roleId;`.
- **Where the reviewer stopped:** it had re-run the tests (pass) and was creating a scratch DB for a browser check. No findings yet.
- **To finish:** make the `EditShiftModal.tsx` edit above. Then in the browser: tick a task on a shift, change its role in Edit, press Ctrl+Z, and confirm the old role comes back with its ticks.

### 3. schedule-views: most edits made, browser check was mid-way, never reported, not reviewed

- **Tasks:**
  1. While dragging in Weekly, tint **every** valid empty cell blue, not just the hovered one (spec ~329).
  2. In Daily, with a shift on the clipboard, clicking a shift block pastes instead of opening Edit (spec ~280).
  3. Weekly "+N more": the badge must not cover blocks, and long or merged blocks stay visible ahead of short ones.
- **Files changed:** `src/schedule/views/WeeklyView.tsx`, `DailyView.tsx`, `layout.ts` (new `clusterLayoutCapped` with priorities) and `views.css`. New `tests/app/weekly-overflow-layout.test.ts`, 3 tests, all pass.
- **What the diff shows:**
  - **Item 1** looks implemented: `dragTints`, computed once per drag start; red = time off, blue = other cells.
  - **Item 2** is implemented with `onClickCapture` on the day card; the copy icon still copies.
  - **Item 3** is implemented: a 34px "more" strip on the right of overflowing clusters, and priority ordering.
- **Where it stopped:** it was building test data (staggered short Sunday shifts, a 6–8 AM shift for Sam) for a scripted headless-Edge check. **None of the three items has been seen in a browser yet.**
- **To finish:**
  - Item 1: whether "valid" should exclude cells where the drop would overlap the dragged person's other shifts. Right now only time off is excluded; compare with the drop handler's own checks.
  - Mobile Weekly at 375px.
  - Screenshot a mid-drag Weekly view, the Daily paste-on-block flow, and a crowded Weekly day.

### 4. manager-pages: edits made, screenshots taken, report never sent, not reviewed

- **Files changed:**
  - `src/manager/SwapsPage.tsx` and `src/manager/TimeOffPage.tsx`: the "Approved Requests (n)" and "Denied Requests (n)" sections now always show, with "No approved requests" / "No denied requests" when empty (spec 6.6 / 6.7).
  - `src/manager/components/RoleModal.tsx` and `src/manager/PresetPage.tsx`: validation errors now also show as a toast (spec: "always toast errors"), and the inline error clears when the field changes.
  - `src/components/shell/shell.css`: the sidebar "Employee View" button gets the `#EFF6FF` background, `#DBEAFE` on hover.
  - `src/manager/manager.css`: likely the Roles card fix that stops "N employees" wrapping, plus styles for the above. Check it.
- **Where it stopped:** it was looking at its own screenshots (`desktop-roles`, `mobile-roles`, `desktop-swaps`, `mobile-role-modal-validation`), apparently its final check. Those screenshots are on the work PC only.
- **To finish:** review the diff. Re-check in the browser at 1280px and 375px:
  - Swaps and Time Off with empty sections;
  - the toast in the Role modal;
  - the sidebar button;
  - long role names on the Roles cards.

### 5. foundation-ui: fix done and reported (18/18 browser checks passed); review barely started; needs a decision

- **Files changed:**
  - `src/components/ui/Modal.tsx`: the header X is replaced by a blue text button, **"Cancel"** by default or **"Done"** through the new `closeLabel` prop (spec ~794). Escape still closes.
  - `src/styles/global.css`: `.modal-close-btn` style.
  - `src/lib/currentPerson.tsx`: Employee View survives a page reload. It is saved in sessionStorage as the manager's id, so it only comes back for that same manager, and it is cleared when the person changes.
  - `src/employee/DayDetailPage.tsx`: an invalid date such as `/shifts/day/2026-02-30` now redirects to today instead of quietly showing it.
- **Verified in a browser:** desktop and mobile modals; Employee View after reload, a stale value, and exit; three invalid-date URLs redirect, and a valid one stays put.
- **⚠ Decision needed:** about 12 modals already have their own footer "Cancel", so they now show **two Cancel buttons**, one in the header and one in the footer:
  - Manager: `RoleModal`, `PersonModal`, `UnavailabilityModal`, `PresetPage`
  - Schedule: `AutoScheduleModal`, `CreateShiftModal`, `EditShiftModal`
  - Employee: `TimeOffRequestModal`, `UnavailabilityModals` (×2)
  - Chat: `NewMessageModal`, `GroupSettingsModal` (2 sub-modals)

  Options:
  - **(a) Follow the spec:** remove the footer Cancels and keep only the primary action in the footer.
  - **(b) Keep the footer Cancels:** add a `hideHeaderClose` prop to `Modal` and use it in those modals.

  Optionally, `GroupSettingsModal` (main) and `RequestSwapModal` could switch to `closeLabel="Done"`.
- **Where the reviewer stopped:** still reading files. No findings yet.

## To finish, in order

1. Decide on the double Cancel buttons (zone 5) and apply the choice to the modals listed above.
2. Add `prev.tasksDone = shift.tasksDone;` in `EditShiftModal.tsx` (zone 2).
3. Review all 5 zones: read each diff, then try to break it, including mobile at 375px, keyboard use and time zones. Faster alternative: re-run the saved workflow with only the review stage, giving each reviewer the zone task and the "Status" notes above.
4. Do the browser checks that never happened: zone 1 (Auto Schedule conflicts), zone 3 (all three items) and zone 2 (Undo, after step 2).
5. Run `npx tsc --noEmit`, `npm test`, `npm run test:smoke` and `npx vite build`.
6. Replace the WIP commit with a proper message, or add commits on top. Then open a PR from `fix/qa-followups` into `lab/step-4-ship`, or into `main` once the lab PRs are merged.
7. Update `docs/lab/REPORT.md`. Its test count (77) predates `tests/app/`, and `npm test` now runs `tests/**/*.test.ts`.

## Items deliberately not changed (decided earlier, see REPORT/DECISIONS)

- **Unavailability "Added by manager":** stays as "the person who added it is a manager". That is the literal reading of the spec.
- **Left as the spec says, or because the spec is silent:**
  - stale swap notifications after a cancel;
  - duplicate emails;
  - quick-entry `12-8` parsing as 12 PM–8 AM;
  - pasting a role the person doesn't hold;
  - managers getting notified about their own edits.
