// Foundation tables only. Module tables (leads, rentals, refunds, ...) are added per docs/data-model.md
// as each module is built. Every operational row carries `branch` for server-side scoping.
import { boolean, check, customType, date, index, integer, jsonb, pgEnum, pgSequence, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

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
  equipment: text('equipment'), // e.g. Porti 8
  remarks: text('remarks'),
  age: integer('age'), // as written on the sleep study form
  weightKg: integer('weight_kg'),
  height: text('height'), // as written, e.g. 5.2
  ...timestamps,
}, (t) => [check('sleep_studies_vitals', sql`(${t.age} is null or ${t.age} between 0 and 120) and (${t.weightKg} is null or ${t.weightKg} between 1 and 400)`)]);

export const rentals = pgTable('rentals', {
  id: uuid('id').primaryKey().defaultRandom(),
  leadId: uuid('lead_id').references(() => leads.id),
  patientId: uuid('patient_id').notNull().references(() => patients.id),
  branch: branch('branch').notNull(),
  startDate: date('start_date', { mode: 'string' }).notNull(),
  endDate: date('end_date', { mode: 'string' }).notNull(),
  monthlyRent: integer('monthly_rent').notNull(), // rent per tenure (name kept from the first build; a 15-day rental stores the 15-day rent)
  deposit: integer('deposit').notNull().default(0),
  status: text('status').notNull().default('active'), // active | ended | returned
  doctorId: uuid('doctor_id').references(() => doctors.id),
  tenure: text('tenure').notNull().default('1_month'), // 15_days | 1_month: one payment per tenure
  machine: text('machine'),
  serialNo: text('serial_no'),
  remarks: text('remarks'),
  accessories: jsonb('accessories').notNull().default(sql`'[]'::jsonb`), // extra charges at onboarding, e.g. [{ name: 'Leakport', amount: 1000 }]; not part of the refundable deposit
  bankDetailsEnc: bytea('bank_details_enc'), // collected at onboarding for the deposit refund; AES-256-GCM
  bankAccountLast4: text('bank_account_last4'),
  returnedOn: date('returned_on', { mode: 'string' }),
  machineCondition: text('machine_condition'), // good | damaged | needs_servicing
  returnRemarks: text('return_remarks'),
  ...timestamps,
}, (t) => [check('rentals_tenure', sql`${t.tenure} in ('15_days','1_month')`)]);

export const sales = pgTable('sales', {
  id: uuid('id').primaryKey().defaultRandom(),
  leadId: uuid('lead_id').references(() => leads.id),
  patientId: uuid('patient_id').notNull().references(() => patients.id),
  branch: branch('branch').notNull(),
  soldOn: date('sold_on', { mode: 'string' }).notNull(),
  machinePrice: integer('machine_price').notNull(),
  consumables: text('consumables'),
  doctorId: uuid('doctor_id').references(() => doctors.id),
  machine: text('machine'),
  serialNo: text('serial_no'),
  remarks: text('remarks'),
  lastServiceOn: date('last_service_on', { mode: 'string' }),
  nextServiceOn: date('next_service_on', { mode: 'string' }), // sold_on + 6 months, then last service + 6 months
  ...timestamps,
});

// Signed physical forms uploaded by operations. One current file per (record, kind); re-uploading replaces it.
export const documents = pgTable('documents', {
  id: uuid('id').primaryKey().defaultRandom(),
  subjectType: text('subject_type').notNull(), // rental | sale | sleep_study
  subjectId: uuid('subject_id').notNull(),
  patientId: uuid('patient_id').notNull().references(() => patients.id),
  branch: branch('branch').notNull(),
  kind: text('kind').notNull(), // rental_agreement | rental_consent | sleep_study_agreement | sleep_study_form | sales_form | sales_consent
  filename: text('filename').notNull(),
  mime: text('mime').notNull(),
  size: integer('size').notNull(),
  data: bytea('data').notNull(),
  uploadedBy: uuid('uploaded_by').references(() => users.id),
  ...timestamps,
}, (t) => [unique('documents_subject_kind').on(t.subjectType, t.subjectId, t.kind)]);

// ---- Tasks and reminders (slice 5) ----
export const messageTemplates = pgTable('message_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  title: text('title').notNull(),
  body: text('body').notNull(), // with {variables}
  active: boolean('active').notNull().default(true),
  ...timestamps,
});

export const reminderRules = pgTable('reminder_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  code: text('code').notNull().unique(),
  journey: text('journey').notNull(), // lead | rental | sale | sleep_study (admin groups by this)
  subjectType: text('subject_type').notNull(),
  anchor: text('anchor').notNull(), // a date column on the subject
  schedule: jsonb('schedule').notNull(), // { days?, months?, every?, from?, until? }
  condition: jsonb('condition'), // { status: [...] }
  assignee: text('assignee').notNull().default('lead_owner'),
  templateCode: text('template_code'),
  title: text('title').notNull(),
  active: boolean('active').notNull().default(true),
  ...timestamps,
});

export const tasks = pgTable('tasks', {
  id: uuid('id').primaryKey().defaultRandom(),
  ruleId: uuid('rule_id').references(() => reminderRules.id, { onDelete: 'set null' }),
  subjectType: text('subject_type').notNull(),
  subjectId: uuid('subject_id').notNull(),
  branch: branch('branch').notNull(),
  assignedTo: uuid('assigned_to').references(() => users.id),
  dueOn: date('due_on', { mode: 'string' }).notNull(),
  title: text('title').notNull(),
  status: text('status').notNull().default('open'), // open | done | snoozed | cancelled
  doneBy: uuid('done_by').references(() => users.id),
  doneAt: timestamp('done_at', { withTimezone: true }),
  snoozedUntil: date('snoozed_until', { mode: 'string' }),
  outcome: text('outcome'), // set when done: follow_up_completed | payment_received | wants_return | extended
  note: text('note'),
  ...timestamps,
}, (t) => [
  unique('tasks_rule_subject_due').on(t.ruleId, t.subjectType, t.subjectId, t.dueOn),
  index('tasks_branch_idx').on(t.branch, t.assignedTo, t.status, t.dueOn),
]);

// ---- Money and refunds (slices 7 and 9) ----
export const receiptSeq = pgSequence('receipt_seq');

export const payments = pgTable('payments', {
  id: uuid('id').primaryKey().defaultRandom(),
  receiptNo: text('receipt_no').notNull().unique(),
  kind: text('kind').notNull(), // rent | deposit | sleep_study | sale | service
  amount: integer('amount').notNull(),
  mode: text('mode').notNull(), // cash | upi | transfer | challan | cheque | other
  utr: text('utr'),
  challanRef: text('challan_ref'),
  receivedOn: date('received_on', { mode: 'string' }).notNull(),
  receivedBy: uuid('received_by').references(() => users.id),
  period: date('period', { mode: 'string' }), // first of month; rent only
  subjectType: text('subject_type').notNull(), // rental | sale | sleep_study
  subjectId: uuid('subject_id').notNull(),
  patientId: uuid('patient_id').notNull().references(() => patients.id),
  branch: branch('branch').notNull(),
  ...timestamps,
}, (t) => [
  check('payments_amount_positive', sql`${t.amount} > 0`),
  check('payments_utr_required', sql`${t.mode} not in ('upi','transfer') or ${t.utr} is not null`),
  check('payments_rent_period', sql`${t.kind} <> 'rent' or ${t.period} is not null`),
  uniqueIndex('payments_rent_period_uniq').on(t.subjectId, t.kind, t.period).where(sql`${t.kind} = 'rent'`),
  index('payments_subject_idx').on(t.subjectType, t.subjectId),
]);

export const doctorCommissions = pgTable('doctor_commissions', {
  id: uuid('id').primaryKey().defaultRandom(),
  doctorId: uuid('doctor_id').notNull().references(() => doctors.id),
  rentalId: uuid('rental_id').notNull().unique().references(() => rentals.id), // one per rental, ever
  amount: integer('amount'), // rule is OPEN (Q6): set when paid
  status: text('status').notNull().default('due'), // due | paid
  payoutMode: text('payout_mode'),
  payoutRef: text('payout_ref'),
  paidOn: date('paid_on', { mode: 'string' }),
  paidBy: uuid('paid_by').references(() => users.id),
  branch: branch('branch').notNull(),
  ...timestamps,
});

export const refunds = pgTable('refunds', {
  id: uuid('id').primaryKey().defaultRandom(),
  subjectType: text('subject_type').notNull(), // rental | sale
  subjectId: uuid('subject_id').notNull(),
  patientId: uuid('patient_id').notNull().references(() => patients.id),
  branch: branch('branch').notNull(),
  reason: text('reason').notNull(),
  returnedOn: date('returned_on', { mode: 'string' }).notNull(),
  collectedBy: uuid('collected_by').references(() => users.id),
  problems: text('problems'),
  depositAmount: integer('deposit_amount').notNull(),
  deductions: jsonb('deductions').notNull().default(sql`'[]'::jsonb`), // [{ type: transport|damage|other, amount, note }]
  refundAmount: integer('refund_amount').notNull(),
  bankDetailsEnc: bytea('bank_details_enc').notNull(), // AES-256-GCM: iv(12) | tag(16) | ciphertext
  bankAccountLast4: text('bank_account_last4').notNull(),
  status: text('status').notNull().default('pending'), // pending | approved | paid | rejected
  approvedBy: uuid('approved_by').references(() => users.id),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  rejectedReason: text('rejected_reason'),
  neftUtr: text('neft_utr'),
  refundedOn: date('refunded_on', { mode: 'string' }),
  challanRef: text('challan_ref'),
  createdBy: uuid('created_by').references(() => users.id),
  ...timestamps,
}, (t) => [check('refunds_amount_nonneg', sql`${t.refundAmount} >= 0`), index('refunds_branch_idx').on(t.branch, t.status)]);
