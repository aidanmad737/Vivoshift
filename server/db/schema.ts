import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  serial,
  text,
  time,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { PresetData } from '../../shared/types.js';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const organization = pgTable('organization', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().default('My Restaurant'),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const people = pgTable('people', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  email: text('email'),
  isManager: boolean('is_manager').notNull().default(false),
  createdAt: ts('created_at').notNull().defaultNow(),
});

export const roles = pgTable('roles', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 100 }).notNull().unique(),
  color: varchar('color', { length: 7 }).notNull(),
  tasks: jsonb('tasks').$type<string[]>().notNull().default([]),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const personRoles = pgTable(
  'person_roles',
  {
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    roleId: integer('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.personId, t.roleId] })],
);

export const shifts = pgTable(
  'shifts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    startTime: ts('start_time').notNull(),
    // numeric comes back as string from the driver; convert at the API boundary.
    durationHours: numeric('duration_hours', { precision: 5, scale: 2 }).notNull(),
    description: text('description'),
    roleId: integer('role_id').references(() => roles.id, { onDelete: 'set null' }),
    tasksDone: jsonb('tasks_done').$type<boolean[]>().notNull().default([]),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [check('shifts_duration_check', sql`${t.durationHours} > 0 and ${t.durationHours} <= 24`)],
);

export const timeOffRequests = pgTable(
  'time_off_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    startTime: ts('start_time').notNull(),
    endTime: ts('end_time').notNull(),
    reason: text('reason'),
    status: text('status').$type<'pending' | 'approved' | 'denied'>().notNull().default('pending'),
    managerMessage: text('manager_message'),
    decidedBy: uuid('decided_by').references(() => people.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [check('time_off_range_check', sql`${t.endTime} > ${t.startTime}`)],
);

export const unavailability = pgTable(
  'unavailability',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    dayOfWeek: integer('day_of_week').notNull(),
    // 'HH:MM:SS' strings
    startTime: time('start_time').notNull(),
    endTime: time('end_time').notNull(),
    reason: text('reason'),
    createdByManager: boolean('created_by_manager').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('unavail_dow_check', sql`${t.dayOfWeek} between 0 and 6`),
    check('unavail_range_check', sql`${t.startTime} < ${t.endTime}`),
    unique('unavail_unique').on(t.personId, t.dayOfWeek, t.startTime, t.endTime),
  ],
);

export const swapRequests = pgTable('swap_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  shiftId: uuid('shift_id')
    .notNull()
    .references(() => shifts.id, { onDelete: 'cascade' }),
  fromPersonId: uuid('from_person_id')
    .notNull()
    .references(() => people.id, { onDelete: 'cascade' }),
  toPersonId: uuid('to_person_id')
    .notNull()
    .references(() => people.id, { onDelete: 'cascade' }),
  status: text('status')
    .$type<'employee_pending' | 'pending' | 'approved' | 'denied'>()
    .notNull()
    .default('employee_pending'),
  managerMessage: text('manager_message'),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const presetTemplate = pgTable('preset_template', {
  id: integer('id').primaryKey().default(1),
  data: jsonb('data').$type<PresetData>().notNull().default({ shifts: [] }),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const conversations = pgTable('conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  type: text('type').$type<'direct' | 'group'>().notNull(),
  name: text('name'),
  adminPersonId: uuid('admin_person_id').references(() => people.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const conversationMembers = pgTable(
  'conversation_members',
  {
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    personId: uuid('person_id')
      .notNull()
      .references(() => people.id, { onDelete: 'cascade' }),
    lastReadAt: ts('last_read_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.conversationId, t.personId] })],
);

export const messages = pgTable(
  'messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    senderId: uuid('sender_id').references(() => people.id, { onDelete: 'set null' }),
    content: text('content').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [check('messages_length_check', sql`char_length(${t.content}) <= 1000`)],
);

export const notifications = pgTable('notifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  personId: uuid('person_id')
    .notNull()
    .references(() => people.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  link: text('link'),
  readAt: ts('read_at'),
  createdAt: ts('created_at').notNull().defaultNow(),
});
