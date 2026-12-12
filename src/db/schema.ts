// Foundation tables only. Module tables (leads, rentals, refunds, ...) are added per docs/data-model.md
// as each module is built. Every operational row carries `branch` for server-side scoping.
import { boolean, check, date, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const branch = pgEnum('branch', ['udupi', 'mangalore', 'shimoga']);

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
};

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  branch: branch('branch'), // null = All branches
  active: boolean('active').notNull().default(true),
  failedLogins: integer('failed_logins').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  ...timestamps,
});

// Roles are data (editable in admin). Permissions are a fixed list in code: src/auth/permissions.ts.
export const roles = pgTable('roles', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
  permissions: text('permissions').array().notNull().default([]),
  ...timestamps,
});

export const userRoles = pgTable(
  'user_roles',
  {
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id').notNull().references(() => roles.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.roleId] })],
);

export const sessions = pgTable('sessions', {
  tokenHash: text('token_hash').primaryKey(), // sha256 of the cookie value; raw token never stored
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const auditLog = pgTable('audit_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').references(() => users.id),
  action: text('action').notNull(), // create | update | delete | approve | view_sensitive | login
  entity: text('entity').notNull(),
  entityId: text('entity_id'),
  diff: jsonb('diff'),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
});

// ---- Master data (slice 3) ----
export const hospitals = pgTable('hospitals', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  region: text('region'),
  branch: branch('branch').notNull(),
  ...timestamps,
});

export const doctors = pgTable('doctors', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  designation: text('designation'),
  phone: text('phone'),
  hospitalId: uuid('hospital_id').references(() => hospitals.id),
  branch: branch('branch').notNull(),
  timings: text('timings'),
  notes: text('notes'),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  ...timestamps,
});

export const patients = pgTable('patients', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  phone: text('phone').notNull(), // normalised 10 digits
  area: text('area'),
  address: text('address'),
  branch: branch('branch').notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id),
  ...timestamps,
}, (t) => [index('patients_phone_idx').on(t.phone)]);

// ---- Leads and conversions (slice 4) ----
export const leads = pgTable('leads', {
  id: uuid('id').primaryKey().defaultRandom(),
  phone: text('phone').notNull(),
  name: text('name').notNull(),
  area: text('area'),
  device: text('device'),
  type: text('type').notNull(), // sleep_study | rental | sale | technical_service
  source: text('source').notNull(), // doctor | website | google | family | other
  sourceDoctorId: uuid('source_doctor_id').references(() => doctors.id),
  branch: branch('branch').notNull(),
  status: text('status').notNull().default('new'), // list is OPEN (Q2); proposal in docs
  assignedTo: uuid('assigned_to').references(() => users.id),
  nextFollowUpOn: date('next_follow_up_on', { mode: 'string' }),
  convertedAt: timestamp('converted_at', { withTimezone: true }),
  patientId: uuid('patient_id').references(() => patients.id),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdBy: uuid('created_by').references(() => users.id),
  ...timestamps,
}, (t) => [
  index('leads_branch_status_idx').on(t.branch, t.status, t.nextFollowUpOn),
  index('leads_phone_idx').on(t.phone),
  check('leads_doctor_source', sql`${t.source} <> 'doctor' or ${t.sourceDoctorId} is not null`),
]);

export const leadEvents = pgTable('lead_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  leadId: uuid('lead_id').notNull().references(() => leads.id, { onDelete: 'cascade' }),
  type: text('type').notNull(), // note | call | status_change | message_prepared | document_uploaded | task_done
  body: text('body'),
  by: uuid('by').references(() => users.id),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
});

export const leadDetails = pgTable('lead_details', {
  leadId: uuid('lead_id').primaryKey().references(() => leads.id, { onDelete: 'cascade' }),
  preciseLocation: text('precise_location'),
  machineDescription: text('machine_description'),
  price: integer('price'),
  rentalPrice: integer('rental_price'),
  deposit: integer('deposit'),
  scheduleAt: timestamp('schedule_at', { withTimezone: true }),
  ...timestamps,
});

export const sleepStudies = pgTable('sleep_studies', {
  id: uuid('id').primaryKey().defaultRandom(),
  leadId: uuid('lead_id').references(() => leads.id),
  patientId: uuid('patient_id').notNull().references(() => patients.id),
  branch: branch('branch').notNull(),
  scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
  doneOn: date('done_on', { mode: 'string' }),
  price: integer('price'),
  doctorId: uuid('doctor_id').references(() => doctors.id),
  ...timestamps,
});

export const rentals = pgTable('rentals', {
  id: uuid('id').primaryKey().defaultRandom(),
  leadId: uuid('lead_id').references(() => leads.id),
  patientId: uuid('patient_id').notNull().references(() => patients.id),
  branch: branch('branch').notNull(),
  startDate: date('start_date', { mode: 'string' }).notNull(),
  endDate: date('end_date', { mode: 'string' }).notNull(),
  monthlyRent: integer('monthly_rent').notNull(),
  deposit: integer('deposit').notNull().default(0),
  status: text('status').notNull().default('active'), // active | ended
  doctorId: uuid('doctor_id').references(() => doctors.id),
  ...timestamps,
});

export const sales = pgTable('sales', {
  id: uuid('id').primaryKey().defaultRandom(),
  leadId: uuid('lead_id').references(() => leads.id),
  patientId: uuid('patient_id').notNull().references(() => patients.id),
  branch: branch('branch').notNull(),
  soldOn: date('sold_on', { mode: 'string' }).notNull(),
  machinePrice: integer('machine_price').notNull(),
  consumables: text('consumables'),
  doctorId: uuid('doctor_id').references(() => doctors.id),
  ...timestamps,
});
