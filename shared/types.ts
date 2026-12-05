// Shared API types used by both the client (src/) and the server (server/).
// All JSON is camelCase. All timestamps are ISO-8601 UTC strings.
// Clock times (unavailability, presets) are 'HH:MM' strings (24h).

export type Id = string; // uuid

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

export interface Organization {
  id: Id;
  name: string;
  createdAt: string;
}

export interface Person {
  id: Id;
  name: string;
  email: string | null;
  isManager: boolean;
  roleIds: number[];
  createdAt: string;
}

export interface Role {
  id: number;
  name: string;
  color: string; // '#RRGGBB'
  tasks: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Shift {
  id: Id;
  personId: Id;
  startTime: string; // ISO UTC
  durationHours: number;
  description: string | null;
  roleId: number | null;
  tasksDone: boolean[];
  createdAt: string;
  updatedAt: string;
}

export type TimeOffStatus = 'pending' | 'approved' | 'denied';

export interface TimeOffRequest {
  id: Id;
  personId: Id;
  startTime: string;
  endTime: string;
  reason: string | null;
  status: TimeOffStatus;
  managerMessage: string | null;
  decidedBy: Id | null;
  createdAt: string;
  updatedAt: string;
}

export interface Unavailability {
  id: Id;
  personId: Id;
  dayOfWeek: number; // 0 = Sunday
  startTime: string; // 'HH:MM'
  endTime: string; // 'HH:MM'
  reason: string | null;
  createdByManager: boolean;
  createdAt: string;
}

export type SwapStatus = 'employee_pending' | 'pending' | 'approved' | 'denied';
export const ACTIVE_SWAP_STATUSES: readonly SwapStatus[] = ['employee_pending', 'pending'];

export interface SwapRequest {
  id: Id;
  shiftId: Id;
  fromPersonId: Id;
  toPersonId: Id;
  status: SwapStatus;
  managerMessage: string | null;
  createdAt: string;
  updatedAt: string;
  /** Snapshot of the shift (joined) so cards can render without another fetch. */
  shift: Shift;
}

export interface PresetRoleRequirement {
  roleId: number;
  count: number;
}

export interface PresetShift {
  id: string;
  dayOfWeek: number; // 0 = Sunday
  startTime: string; // 'HH:MM'
  endTime: string; // 'HH:MM'
  durationHours: number;
  description?: string;
  roles: PresetRoleRequirement[];
}

export interface PresetData {
  shifts: PresetShift[];
}

export interface PresetTemplate {
  data: PresetData;
  updatedAt: string;
}

export type ConversationType = 'direct' | 'group';

export interface ConversationMember {
  personId: Id;
  name: string;
  lastReadAt: string;
}

export interface Message {
  id: Id;
  conversationId: Id;
  senderId: Id | null; // null => "Former member"
  senderName: string | null; // null => "Former member"
  content: string;
  createdAt: string;
}

export interface ConversationSummary {
  id: Id;
  type: ConversationType;
  name: string | null; // groups only
  adminPersonId: Id | null;
  members: ConversationMember[];
  lastMessage: Message | null;
  unreadCount: number;
  createdAt: string;
  updatedAt: string;
}

export type NotificationType =
  | 'time_off_requested'
  | 'time_off_decided'
  | 'swap_requested'
  | 'swap_accepted'
  | 'swap_declined'
  | 'swap_decided'
  | 'schedule_updated'
  | 'schedule_posted';

export interface AppNotification {
  id: Id;
  personId: Id;
  type: NotificationType;
  title: string;
  body: string;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface Badges {
  unreadMessages: number;
  pendingSwaps: number; // swaps in 'pending' (manager queue)
  pendingTimeOff: number; // time off in 'pending' (manager queue)
  incomingSwaps: number; // swaps to current person in 'employee_pending'
  unreadNotifications: number;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export interface TimeOffConflict {
  kind: 'time_off';
  personId: Id;
  personName: string;
  timeOffId: Id;
  startTime: string;
  endTime: string;
  reason: string | null;
  status: TimeOffStatus;
}

export interface UnavailabilityConflict {
  kind: 'unavailability';
  personId: Id;
  personName: string;
  unavailabilityId: Id;
  dayOfWeek: number;
  startTime: string; // 'HH:MM'
  endTime: string; // 'HH:MM'
  reason: string | null;
}

export type SoftConflict = TimeOffConflict | UnavailabilityConflict;

/** Generic error body for 4xx/5xx. */
export interface ApiErrorBody {
  error: string; // machine code, e.g. 'overlap', 'forbidden', 'validation', 'not_found'
  message: string; // human readable, show in toast
}

/** 409 overlap (hard block, cannot be overridden). */
export interface OverlapErrorBody extends ApiErrorBody {
  error: 'overlap';
}

/** 409 soft conflict; retry with overrideConflicts: true. */
export interface SoftConflictErrorBody extends ApiErrorBody {
  error: 'time_off_conflict' | 'unavailability_conflict';
  conflicts: SoftConflict[];
}

// ---------------------------------------------------------------------------
// Request payloads
// ---------------------------------------------------------------------------

// People
export interface CreatePersonInput {
  name: string;
  email?: string | null;
  isManager?: boolean;
  roleIds?: number[];
}
export interface UpdatePersonInput {
  name?: string;
  email?: string | null;
  isManager?: boolean;
}
export interface SetPersonRolesInput {
  roleIds: number[];
}
export interface BulkCreatePeopleInput {
  people: CreatePersonInput[];
}

// Roles
export interface CreateRoleInput {
  name: string;
  color: string;
  tasks?: string[];
}
export interface UpdateRoleInput {
  name?: string;
  color?: string;
  tasks?: string[];
}
/** PUT /roles/:id/people — the full list of people who have this role. */
export interface SetRolePeopleInput {
  personIds: Id[];
}

// Shifts
export interface ShiftInput {
  /** Only used by Undo to restore a deleted shift with its original id. */
  id?: Id;
  /** Only used by Undo restore; otherwise tasks are reset from the role (rule 5). */
  tasksDone?: boolean[];
  personId: Id;
  startTime: string; // ISO
  durationHours: number;
  description?: string | null;
  roleId?: number | null;
}
/** POST /api/shifts — bulk create. */
export interface CreateShiftsInput {
  shifts: ShiftInput[];
  overrideConflicts?: boolean;
  /** Set by Undo replays etc. to suppress "Schedule Updated" notifications. Default false. */
  silent?: boolean;
}
export interface CreateShiftsItemError {
  index: number;
  personId: Id;
  personName: string;
  error: 'overlap' | 'validation';
  message: string;
}
/**
 * POST /api/shifts response (201 when at least one created, 400 when all failed validation/overlap).
 * If any item has a soft conflict and overrideConflicts is not set, NOTHING is created and the
 * server returns 409 SoftConflictErrorBody (with all soft conflicts in the batch) instead.
 */
export interface CreateShiftsResult {
  created: Shift[];
  errors: CreateShiftsItemError[];
}
export interface UpdateShiftInput {
  personId?: Id;
  startTime?: string;
  durationHours?: number;
  description?: string | null;
  roleId?: number | null;
  overrideConflicts?: boolean;
  silent?: boolean;
  /**
   * Undo only: honored ONLY together with `silent: true` AND a `roleId` that changes the shift's role
   * (ignored otherwise; toggling tasks stays employee-only, rule 11). Applied after the role-change
   * reset (rule 5) and fitted to the final role's task count. Non-boolean entries -> 400.
   */
  tasksDone?: boolean[];
}
export interface BulkDeleteShiftsInput {
  ids: Id[];
  silent?: boolean;
}
export interface BulkDeleteShiftsResult {
  deleted: Shift[];
}
/** weekStart = local Monday 00:00 as ISO; server deletes start_time in [weekStart, weekStart+7d). */
export interface ClearWeekInput {
  weekStart: string;
}
export interface ClearWeekResult {
  deleted: Shift[];
}
export interface ToggleTaskInput {
  index: number;
  done: boolean;
}

// Conflicts
export interface ConflictCheckInput {
  personIds: Id[];
  start: string; // ISO
  durationHours: number;
  /** include pending time off too (Create modal warnings). Default true. */
  includePending?: boolean;
}
export interface ConflictCheckResult {
  timeOff: TimeOffConflict[];
  unavailability: UnavailabilityConflict[];
}

// Time off
export interface CreateTimeOffInput {
  startTime: string;
  endTime: string;
  reason?: string | null;
  /** managers may create on behalf of someone; defaults to current person */
  personId?: Id;
}
export interface DecideInput {
  action: 'approve' | 'deny';
  message?: string | null;
}

// Unavailability
export interface CreateUnavailabilityInput {
  personId: Id;
  daysOfWeek: number[];
  startTime: string; // 'HH:MM'
  endTime: string; // 'HH:MM'
  reason?: string | null;
}
export interface UpdateUnavailabilityInput {
  startTime?: string;
  endTime?: string;
  reason?: string | null;
}

// Swaps
export interface CreateSwapInput {
  shiftId: Id;
  toPersonId: Id;
}
export interface AcceptAndApproveInput {
  message?: string | null;
}

// Preset
export interface PutPresetInput {
  data: PresetData;
}

// Scheduler
export interface SchedulerAssignment {
  personId: Id;
  personName: string;
  roleId: number;
  roleName: string;
  presetShiftId: string;
  dayOfWeek: number;
  startTime: string; // ISO
  durationHours: number;
  description: string; // "{roleName} - {dayName}"
}
export interface SchedulerPreviewInput {
  weekStart: string; // ISO of local Monday 00:00
  clearFirst?: boolean;
}
export interface SchedulerPreviewResult {
  assignments: SchedulerAssignment[];
  conflicts: string[];
}
export interface SchedulerCommitInput {
  weekStart: string;
  clearFirst: boolean;
  assignments: SchedulerAssignment[];
}
export interface SchedulerCommitResult {
  created: Shift[];
  cleared: number;
  conflicts: string[];
}

// Conversations
export interface CreateDirectInput {
  personId: Id;
}
export interface CreateGroupInput {
  memberIds: Id[]; // excluding creator; creator is added automatically
  name?: string | null;
}
export interface SendMessageInput {
  content: string;
}
export interface UpdateConversationInput {
  name?: string;
  adminPersonId?: Id;
}
export interface AddMembersInput {
  personIds: Id[];
}
export interface RemoveMemberInput {
  personId: Id;
}
export interface MessagesPage {
  messages: Message[]; // chronological (oldest first)
  hasMore: boolean;
}

// Settings / org
export interface UpdateOrganizationInput {
  name: string;
}
export interface ExportData {
  version: 1;
  exportedAt: string;
  organization: Organization;
  people: Person[];
  roles: Role[];
  shifts: Shift[];
  timeOff: TimeOffRequest[];
  unavailability: Unavailability[];
  swaps: Omit<SwapRequest, 'shift'>[];
  preset: PresetData;
  conversations: { id: Id; type: ConversationType; name: string | null; adminPersonId: Id | null; createdAt: string; updatedAt: string }[];
  conversationMembers: { conversationId: Id; personId: Id; lastReadAt: string }[];
  messages: Message[];
  notifications: AppNotification[];
}

export interface OkResult {
  ok: true;
}
