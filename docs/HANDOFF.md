# Handoff: QA follow-up fixes

Updated 2026-12-06 (home PC). This file describes branch `fix/qa-followups`. The lab work (Steps 1–4) is finished and lives on its own branches; see `docs/lab/REPORT.md`.

**Status: finished, reviewed and browser-checked. PR open: [#1](https://github.com/aidanmad737/Vivoshift/pull/1).** The "To finish" list from the work-PC handoff is done. The lab PRs (#2–#5) are open too; see "Next" below. As of 2026-12-06, none of the five is merged.

## Where everything is

| Branch | State |
|---|---|
| `main` | The app baseline from before the lab. |
| `lab/step-1-tests` → `lab/step-2-db-enforcement` → `lab/step-3-mcp` → `lab/step-4-ship` | Done and verified. Stacked: each branch starts from the one before. One PR per step. |
| `fix/qa-followups`, based on `lab/step-4-ship` | Done (this file). The WIP commit from the work PC, then three code commits, a CI update and handoff notes. |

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

`./.pglite` is not in git, so each PC starts with fresh seed data. If the repo is on a drive that doesn't record file ownership, git refuses to run there; use `git -c safe.directory=<repo path> ...`.

## What was done on the home PC

1. **Double Cancel buttons (decision: follow the spec, line ~794).** The header Cancel/Done is now the only close control.
   - Removed the footer Cancel from Role, Person, Preset, Time Off, both employee Unavailability modals, Auto Schedule (first step; "Back" on the preview step stays), Create Shift, Edit Shift and New Message.
   - Removed it from the Group Settings sub-screens too; there it duplicated the back arrow.
   - Group Settings, Manage Roles and the manager Unavailability modal save as you go, so they use `closeLabel="Done"` and have no footer.
   - Kept on purpose: the inline "Cancel" of the add-period form inside the manager Unavailability modal (it only folds the form), and the spec's own Cancel buttons in the Conflict modal, the confirmation dialog and the Request Swap header.
2. **Undo restores task ticks** (zone 2). `EditShiftModal` now records `prev.tasksDone` on a role change.
3. **Review.** An adversarial Codex review of the whole branch raised 9 findings. Record: `.agents/reviews/20261204-170313-review-6d46.json` (local only, not in git). Fixed:
   - **Task ticks stay employee-only (rule 11).** A silent PATCH honors `tasksDone` only when the same call changes the role, which is exactly the Undo case. Otherwise it is ignored, so a manager can't tick tasks.
   - **Weekly drag tint matches what the API accepts.** A cell is blue only if moving the dragged shift(s) there, duration kept, would not overlap the same person's other shifts. The check uses all shifts, including ones hidden by the role filter, and rounds ends to whole minutes like the API. Hovering an invalid cell only outlines it.
   - **Scheduler commit conflicts:** requirements are matched in two passes. First, each preset entry takes the assignments the preview made for it. Then leftovers fill any matching entry that is still short. A skip is now reported against the right entry when two entries share role and time, and a shift whose entry was deleted or re-timed since the preview still counts where it really fits.
   - **Manage Roles and manager Unavailability** had a header Cancel and a footer Done. They now have the header Done only.
   - **Daily:** Enter or Space on a shift block pastes while a shift is on the clipboard, the same as a click.
   - **New tests:** a clear-first commit whose only assignment overlaps after the delete (409, and the clear is rolled back); twin preset entries; an entry re-timed after the preview.
   - **Second round.** A multi-agent review of the fixes above ran three finders with different lenses (server, client, modals) and two skeptics per finding. It raised 5 findings. Both skeptics refuted 4 of them:
     - POST `/shifts` accepting `tasksDone` (older code, same class as the rule 11 residual below);
     - the Group Settings sub-screens' "Cancel" closing the whole dialog (the back arrow goes back);
     - Enter on the copy icon;
     - Undo re-ticking from a stale cache.

     The skeptics split on 1, the re-timed preset entry. It is fixed by the two-pass matching above.
4. **Browser checks: 40 of 40 pass** (Chromium, 1280px and 375px, `America/Denver`). The script is [docs/handoff/browser-checks.mjs](handoff/browser-checks.mjs). It resets the demo data, then checks:
   - **Zone 1:** Auto Schedule after a shift is added behind the preview's back. The commit kept 60 of 61, and the "Scheduling Conflicts" card names the skipped person.
   - **Zone 2:** tick tasks as the employee, change the role in Edit, then Ctrl+Z. The role and ticks come back.
   - **Zone 3:**
     - Weekly drag tints, including a cell that would overlap and a hovered invalid cell.
     - Escape cancels a drag.
     - Daily paste by click and by Enter on a block. Escape clears the clipboard.
     - A crowded Weekly day: the "+N more" badge covers no block, and long and merged blocks stay visible.
     - Mobile schedule has no horizontal scroll.
   - **Zones 4 and 5:**
     - Swaps and Time Off always show their sections.
     - Role modal errors also toast.
     - Long role names on the Roles cards.
     - Sidebar Employee View button colour.
     - One close button per modal, on desktop and mobile.
5. **Checks:** `npx tsc --noEmit` passes. `npm test`: see `docs/lab/REPORT.md` (section "After the lab"). Smoke tests: 95 / 120 / 74 / 1765 checks, all pass. `npx vite build` passes.

## Deferred (reviewed, judged not worth it now)

- **Concurrent write during a scheduler commit.** If another request adds an overlapping shift between the commit's re-check and its insert, the database exclusion constraint refuses it and the whole commit returns 409, as before this branch. Data stays correct. A fix would retry with savepoints.
- **Undo after the old role's tasks were reordered.** Ticks are restored by position. If the role's task list was reordered between the edit and Ctrl+Z, ticks land on the wrong tasks. A fix would restore by task name, like the role-edit remap does.
- **Residual of the rule 11 fix.** A manager could still change a role and change it back with chosen ticks through the API. Fully closing it needs the server to remember the checklist from the role change. The app has no login, so "View as" lets anyone act as anyone anyway.
- **DST.** A preset that spans the spring-forward hour (e.g. Sunday 01:00–04:00) can show two different time ranges for the same slot in the commit conflict list.
- **"+N more" packing.** The capped layout places blocks greedily by priority. In contrived clusters it hides a block that a smarter packing could have shown. It never overlaps blocks, and the badge lists the rest.
- **Two tabs.** With Employee View open in one tab and a different person picked in another, reloading the first tab follows the browser-wide person and drops the preview. This was judged the safe outcome.

## Items deliberately not changed (decided earlier, see REPORT/DECISIONS)

- **Unavailability "Added by manager":** stays as "the person who added it is a manager". That is the literal reading of the spec.
- **Left as the spec says, or because the spec is silent:**
  - stale swap notifications after a cancel;
  - duplicate emails;
  - quick-entry `12-8` parsing as 12 PM–8 AM;
  - pasting a role the person doesn't hold;
  - managers getting notified about their own edits.

## Next

1. ~~Push `fix/qa-followups`.~~ Done 2026-12-04.
2. ~~Open the PRs.~~ Done 2026-12-05 with the GitHub CLI (`gh`, logged in on the home PC; the Claude GitHub connector can read but gets 403 when creating PRs):

   | PR | Branch → base |
   |---|---|
   | [#2](https://github.com/aidanmad737/Vivoshift/pull/2) | `lab/step-1-tests` → `main` |
   | [#3](https://github.com/aidanmad737/Vivoshift/pull/3) | `lab/step-2-db-enforcement` → `lab/step-1-tests` |
   | [#4](https://github.com/aidanmad737/Vivoshift/pull/4) | `lab/step-3-mcp` → `lab/step-2-db-enforcement` |
   | [#5](https://github.com/aidanmad737/Vivoshift/pull/5) | `lab/step-4-ship` → `lab/step-3-mcp` |
   | [#1](https://github.com/aidanmad737/Vivoshift/pull/1) | `fix/qa-followups` → `lab/step-4-ship` |

3. Merge in order: #2, #3, #4, #5, #1. Before merging each one, retarget the next PR in the stack to `main`, so GitHub doesn't close it when the merged branch is deleted. Consider squashing the WIP commit in #1.
4. ~~Get CI running.~~ Fixed 2026-12-05. CI (`.github/workflows/ci.yml`, added in step 4) passes on [#5](https://github.com/aidanmad737/Vivoshift/pull/5) and [#1](https://github.com/aidanmad737/Vivoshift/pull/1).
   - **Cause:** GitHub had never registered the workflow. The file lived only on branches it never ran on, so PR events started nothing. GitHub doesn't document this.
   - **Fix:** one push-triggered run from a throwaway branch (since deleted) registered "CI". Closing and reopening the PRs then started it.
   - **Since the fix:** every push to #1 has started CI by itself, and every run has passed. The last one checked ran on 927a681 ([run 47585658221](https://github.com/aidanmad737/Vivoshift/actions/runs/47585658221), 1m25s).
   - **If it happens again:** check `gh api repos/aidanmad737/Vivoshift/actions/workflows`. If CI isn't listed, give it one run, then close and reopen the PR.
   - #2–#4 never show CI, because `ci.yml` arrives in step 4. CI will run on every PR once it is on `main`.
   - **Actions bumped to v5** on this branch (commit 34c75d0): `actions/checkout` and `actions/setup-node` v4 targeted the deprecated Node.js 20 runtime and logged a warning on every run. v5 runs on Node.js 24, and CI passes with no warnings. #5 still uses v4 and keeps the warning until #1 merges. That does no harm. PR #1's description lists the bump under "CI" and in "Testing".
