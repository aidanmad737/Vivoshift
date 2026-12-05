# Vivoshift API contract

All routes live under `/api`. JSON in and out, camelCase, types in `shared/types.ts`.
Every request carries `X-Person-Id` (current person) and `X-Timezone` (browser IANA zone).
Errors: `{ error, message }` (`ApiErrorBody`). 403 `forbidden` for manager-only routes called by employees.
Soft-conflict 409s add `conflicts: SoftConflict[]`. Overlap 409: `{error:'overlap', message:'{Name} is already scheduled during this time.'}`.

"M" = manager only. "Self" = the current person's own records.

## Organization / settings — `server/routes/org.ts` (`orgRoutes`)
| Method | Path | Body | Returns |
|---|---|---|---|
| GET | /org | – | `Organization` |
| PATCH | /org (M) | `UpdateOrganizationInput` | `Organization` |
| GET | /org/export (M) | – | `ExportData` |
| POST | /org/import (M) | `ExportData` | `OkResult` (replaces all data) |
| POST | /org/reset (M) | – | `OkResult` (re-runs the seed) |

## People — `server/routes/people.ts` (`peopleRoutes`)
| GET | /people | – | `Person[]` sorted by name (works without X-Person-Id) |
| GET | /people/:id | – | `Person` |
| POST | /people (M) | `CreatePersonInput` | `Person` (auto-added to the "Everyone" group) |
| POST | /people/bulk (M) | `BulkCreatePeopleInput` | `Person[]` |
| PATCH | /people/:id | `UpdatePersonInput` | `Person`. Managers: anyone. Employees: only self, only name/email. |
| DELETE | /people/:id (M) | – | `OkResult`. 400 "You cannot delete yourself." |
| PUT | /people/:id/roles (M) | `SetPersonRolesInput` | `Person` |
| POST | /people/:id/promote (M) | – | `Person` |
| POST | /people/:id/demote (M) | – | `Person` (400 when last manager) |

## Roles — `server/routes/roles.ts` (`rolesRoutes`)
| GET | /roles | – | `Role[]` sorted by name |
| POST | /roles (M) | `CreateRoleInput` | `Role` (409 `duplicate` if the name exists) |
| PATCH | /roles/:id (M) | `UpdateRoleInput` | `Role` (task edits remap `tasksDone` on its shifts, rule 5) |
| DELETE | /roles/:id (M) | – | `OkResult` (shifts get roleId null, tasksDone []) |
| PUT | /roles/:id/people (M) | `SetRolePeopleInput` | `Person[]` (all people, updated) |

## Shifts — `server/routes/shifts.ts` (`shiftsRoutes`)
| GET | /shifts?from=ISO&to=ISO | – | `Shift[]` with start_time in [from,to), sorted by start |
| POST | /shifts (M) | `CreateShiftsInput` | 201 `CreateShiftsResult`. If any item has a soft conflict and no override: 409 soft conflict for the whole batch, nothing created. If EVERY item fails: 409 overlap (any overlap) or 400 validation, body `{error,message,errors}` |
| PATCH | /shifts/:id (M) | `UpdateShiftInput` | `Shift` (409 overlap / soft conflict). Changing `roleId` resets `tasksDone` to all false (rule 5). Undo: with `silent: true` and a `roleId` that changes the role, an optional `tasksDone` (boolean[]) is applied after that reset, padded/truncated to the final role's task count (non-boolean entries or a non-array → 400); otherwise `tasksDone` is ignored (toggling tasks stays employee-only, rule 11) |
| DELETE | /shifts/:id?silent=1 (M) | – | `Shift` (the deleted row, for Undo) |
| POST | /shifts/bulk-delete (M) | `BulkDeleteShiftsInput` | `BulkDeleteShiftsResult` |
| POST | /shifts/clear-week (M) | `ClearWeekInput` | `ClearWeekResult` |
| PATCH | /shifts/:id/tasks | `ToggleTaskInput` | `Shift` (only the shift's own person may toggle; 403 otherwise) |

Manager writes (not `silent`) notify the affected person(s) with "Schedule Updated" (link `/shifts?date=YYYY-MM-DD`).

## Conflicts — `server/routes/conflicts.ts` (`conflictsRoutes`)
| POST | /conflicts/check | `ConflictCheckInput` | `ConflictCheckResult` |

## Time off — `server/routes/timeOff.ts` (`timeOffRoutes`)
| GET | /time-off | – | `TimeOffRequest[]` newest first. Managers: all. Employees: self. |
| POST | /time-off | `CreateTimeOffInput` | `TimeOffRequest` (rule 8 validation; notifies all managers) |
| POST | /time-off/:id/decide (M) | `DecideInput` | `TimeOffRequest` (pending only; notifies requester) |
| DELETE | /time-off/:id | – | `OkResult` (self any status, or manager) |

## Unavailability — `server/routes/unavailability.ts` (`unavailabilityRoutes`)
| GET | /unavailability?personId= | – | `Unavailability[]` (all people when personId omitted; readable by anyone) |
| POST | /unavailability | `CreateUnavailabilityInput` | `Unavailability[]` one per day (existing duplicates skipped). Employees: self only. `createdByManager` = current person is a manager. |
| PATCH | /unavailability/:id | `UpdateUnavailabilityInput` | `Unavailability` (self or manager) |
| DELETE | /unavailability/:id | – | `OkResult` (self or manager) |

## Swaps — `server/routes/swaps.ts` (`swapsRoutes`)
| GET | /swaps | – | `SwapRequest[]` newest first. Managers: all. Employees: from or to self. |
| POST | /swaps | `CreateSwapInput` | `SwapRequest` |
| POST | /swaps/:id/accept | – | `SwapRequest` (target only; first accept wins) |
| POST | /swaps/:id/decline | – | `OkResult` (target only; deletes) |
| POST | /swaps/:id/cancel | – | `OkResult` (requester only; deletes) |
| POST | /swaps/:id/decide (M) | `DecideInput` | `SwapRequest` (pending only) |
| POST | /swaps/:id/accept-and-approve (M) | `AcceptAndApproveInput` | `SwapRequest` (manager who is the target of an employee_pending request) |

## Preset — `server/routes/preset.ts` (`presetRoutes`)
| GET | /preset | – | `PresetTemplate` |
| PUT | /preset (M) | `PutPresetInput` | `PresetTemplate` |

## Scheduler — `server/routes/scheduler.ts` (`schedulerRoutes`)
| POST | /scheduler/preview (M) | `SchedulerPreviewInput` | `SchedulerPreviewResult` |
| POST | /scheduler/commit (M) | `SchedulerCommitInput` | `SchedulerCommitResult` |

## Conversations — `server/routes/conversations.ts` (`conversationsRoutes`)
| GET | /conversations | – | `ConversationSummary[]` (member of; updatedAt desc) |
| GET | /conversations/:id | – | `ConversationSummary` |
| POST | /conversations/direct | `CreateDirectInput` | `ConversationSummary` (existing or new) |
| POST | /conversations/group | `CreateGroupInput` | `ConversationSummary` |
| GET | /conversations/:id/messages?before=ISO&limit=50 | – | `MessagesPage` |
| POST | /conversations/:id/messages | `SendMessageInput` | `Message` |
| POST | /conversations/:id/read | – | `OkResult` |
| PATCH | /conversations/:id | `UpdateConversationInput` | `ConversationSummary` (admin only) |
| POST | /conversations/:id/members | `AddMembersInput` | `ConversationSummary` (admin only) |
| DELETE | /conversations/:id/members/:personId | – | `ConversationSummary` (admin only) |
| POST | /conversations/:id/leave | – | `OkResult` (admin must transfer first) |
| DELETE | /conversations/:id | – | `OkResult` (direct: any member, deletes for both; group: admin) |

## Notifications & badges — `server/routes/notifications.ts`, `server/routes/badges.ts`
| GET | /notifications | – | `AppNotification[]` newest first (max 50) |
| POST | /notifications/:id/read | – | `OkResult` |
| POST | /notifications/read-all | – | `OkResult` |
| GET | /badges | – | `Badges` |

## In-app routes (used by notification `link`s)
- Both apps: `/timeoff`, `/swaps`, `/chat`, `/chat/:id`, `/shifts?date=YYYY-MM-DD`.
- Manager app redirects `/shifts?date=X` to `/schedule?week=X`. Employee app opens day detail `/shifts/day/X`.
