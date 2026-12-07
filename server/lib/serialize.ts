import type { InferSelectModel } from 'drizzle-orm';
import type * as s from '../db/schema.js';
import type {
  AppNotification,
  NotificationType,
  Organization,
  Person,
  Role,
  Shift,
  TimeOffRequest,
  Unavailability,
} from '../../shared/types.js';

export type PersonRow = InferSelectModel<typeof s.people>;
export type RoleRow = InferSelectModel<typeof s.roles>;
export type ShiftRow = InferSelectModel<typeof s.shifts>;
export type TimeOffRow = InferSelectModel<typeof s.timeOffRequests>;
export type UnavailRow = InferSelectModel<typeof s.unavailability>;
export type SwapRow = InferSelectModel<typeof s.swapRequests>;
export type NotificationRow = InferSelectModel<typeof s.notifications>;
export type OrgRow = InferSelectModel<typeof s.organization>;

const iso = (d: Date) => d.toISOString();
/** 'HH:MM:SS' -> 'HH:MM' */
export const hhmm = (t: string) => t.slice(0, 5);

export const toOrganization = (r: OrgRow): Organization => ({ id: r.id, name: r.name, createdAt: iso(r.createdAt) });

export const toPerson = (r: PersonRow, roleIds: number[]): Person => ({
  id: r.id,
  name: r.name,
  email: r.email,
  isManager: r.isManager,
  roleIds: [...roleIds].sort((a, b) => a - b),
  createdAt: iso(r.createdAt),
});

export const toRole = (r: RoleRow): Role => ({
  id: r.id,
  name: r.name,
  color: r.color,
  tasks: r.tasks ?? [],
  createdAt: iso(r.createdAt),
  updatedAt: iso(r.updatedAt),
});

export const toShift = (r: ShiftRow): Shift => ({
  id: r.id,
  personId: r.personId,
  startTime: iso(r.startTime),
  durationHours: Number(r.durationHours),
  description: r.description,
  roleId: r.roleId,
  tasksDone: r.tasksDone ?? [],
  createdAt: iso(r.createdAt),
  updatedAt: iso(r.updatedAt),
});

export const toTimeOff = (r: TimeOffRow): TimeOffRequest => ({
  id: r.id,
  personId: r.personId,
  startTime: iso(r.startTime),
  endTime: iso(r.endTime),
  reason: r.reason,
  status: r.status,
  managerMessage: r.managerMessage,
  decidedBy: r.decidedBy,
  createdAt: iso(r.createdAt),
  updatedAt: iso(r.updatedAt),
});

export const toUnavailability = (r: UnavailRow): Unavailability => ({
  id: r.id,
  personId: r.personId,
  dayOfWeek: r.dayOfWeek,
  startTime: hhmm(r.startTime),
  endTime: hhmm(r.endTime),
  reason: r.reason,
  createdByManager: r.createdByManager,
  createdAt: iso(r.createdAt),
});

export const toNotification = (r: NotificationRow): AppNotification => ({
  id: r.id,
  personId: r.personId,
  type: r.type as NotificationType,
  title: r.title,
  body: r.body,
  link: r.link,
  readAt: r.readAt ? iso(r.readAt) : null,
  createdAt: iso(r.createdAt),
});

/** Shift end as Date (end is never stored). */
export const shiftEnd = (r: { startTime: Date; durationHours: string | number }) =>
  new Date(r.startTime.getTime() + Math.round(Number(r.durationHours) * 60) * 60_000);
