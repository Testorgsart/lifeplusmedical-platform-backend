# Data model

Status: **v1.1, 12 Dec 2026. Operations tables built (20 tables, migrations 0000 to 0003).** Built differs from the draft below in these ways:
- `documents` exists (below). No `report_sends`, `equipment_register` or service/marketing tables yet; `rentals`/`sales` have no `equipment_id`.
- `message_templates` has a `title`; `reminder_rules` has a `journey` column and a different `schedule` shape (see reminders-spec).
- `payments` has `receipt_no` (unique, from `receipt_seq`); `doctor_commissions.amount` is nullable and set when paid (Q6 open) and has `payout_mode`, `payout_ref`.
- Refund deductions are a `jsonb` array on `refunds` (no `refund_deductions` table); `challan_ref` text replaces `challan_document_id`.

Original status line:
- **Foundation:** built, in [`src/db/schema.ts`](../src/db/schema.ts).
- **Operations + refunds:** must be frozen by 2 Dec.
- **Marketing and service:** frozen after the POC's input (5 Dec).

The code is the source of truth once a table exists. This file describes intent and constraints. Update both in the same commit.

## Conventions

- `id uuid` primary key, `created_at`, `updated_at` (timestamptz) on every table. `created_by uuid → users` on rows staff create.
- `branch` enum (`udupi | mangalore | shimoga`) on **every operational row**. Server filters by it (see [rbac.md](rbac.md)).
- Money: `integer` rupees (no paise; no GST billing). Revisit if paise are ever needed.
- Dates without time (`date`) for business days (start_date, due_on). `timestamptz` for events. Business time zone: Asia/Kolkata.
- Phone: stored normalised as 10 digits (Indian mobile), displayed as-is, `+91` added when building wa.me links.
- Soft delete (`deleted_at`) only where history matters: leads, patients, doctors, documents. Everything else hard-deletes with an audit row.
- Enums are Postgres enums or `text` + check constraint. Status lists marked OPEN stay `text` until frozen.

## Foundation (built)

| Table | Columns | Notes |
|---|---|---|
| `users` | name, username (unique), password_hash, branch (null = All), active, failed_logins, locked_until | |
| `roles` | name (unique), permissions text[] | Editable in admin. Permission strings are fixed in code ([rbac.md](rbac.md)) |
| `user_roles` | user_id, role_id (PK both) | A user may hold several roles |
| `sessions` | token_hash (PK), user_id, expires_at | sha256 of cookie value |
| `audit_log` | user_id, action, entity, entity_id, diff jsonb, at | action: create, update, delete, approve, view_sensitive, login |

## Shared master data

| Table | Columns | Notes |
|---|---|---|
| `patients` | name, phone, area, address, branch | Created when a lead converts, or directly. Index on phone |
| `hospitals` | name, region, branch | Marketing groups by region |
| `doctors` | name, designation, phone, hospital_id, branch, timings (text), marketing_status, notes | Used by operations (lead source, commission, reports) and marketing |

## Operations

| Table | Columns | Constraints / notes |
|---|---|---|
| `leads` | phone, name, area, device (text), type, source, source_doctor_id, branch, status, assigned_to, next_follow_up_on, converted_at, patient_id | type ∈ `sleep_study, rental, sale, technical_service`. source ∈ `doctor, website, google, family, other`. `source_doctor_id` required iff source = doctor. status list OPEN (default `new`). Index (branch, status, next_follow_up_on) |
| `lead_events` | lead_id, type, body, by, at | type ∈ `note, call, status_change, message_prepared, document_uploaded`. Append-only timeline |
| `lead_details` | lead_id (PK), precise_location, machine_description, price, rental_price, deposit, schedule_at | Branch-head step. Required fields depend on lead type (operations PLAN) |
| `sleep_studies` | lead_id, patient_id, branch, scheduled_at, done_on (date), price, doctor_id, equipment, remarks, age, weight_kg, height (as on the form; age 0 to 120, weight 1 to 400) | `done_on` anchors the sleep-study reminders |
| `rentals` | lead_id, patient_id, equipment_id, branch, start_date, end_date, monthly_rent (rent per tenure), deposit, status, doctor_id, tenure, accessories (jsonb [{name, amount}], extra charges such as leakport/hospipe, not refundable), machine, serial_no, remarks, bank_details_enc, bank_account_last4, returned_on, machine_condition, return_remarks | status ∈ `active, ended, returned`; tenure ∈ `15_days, 1_month`; bank details AES-256-GCM, taken at conversion when deposit > 0. Extension = update end_date (reminders regenerate); history via audit_log |
| `sales` | lead_id, patient_id, equipment_id, branch, sold_on, machine_price, consumables (text), doctor_id, machine, serial_no, remarks, last_service_on, next_service_on | Creates/links an `equipment_register` row (service module) |
| `payments` | kind, amount, mode, utr, challan_ref, received_on, received_by, period (date, first of month), subject_type, subject_id, patient_id, branch | kind ∈ `rent, deposit, sleep_study, sale, service`. mode ∈ `cash, upi, transfer, challan, cheque, other`. **CHECK: utr not null when mode ∈ (upi, transfer)**. `period` required for kind = rent. Unique (subject_id, kind, period) for rent |
| `doctor_commissions` | doctor_id, rental_id, amount, status, paid_on, paid_by, branch | **unique(rental_id)**: one per rental, ever. Created when the rental's first rent payment is recorded. status ∈ `due, paid`. Amount rule OPEN (per doctor or global) |
| `documents` | storage_key, filename, mime, size, doc_type, patient_id, lead_id, subject_type, subject_id, branch, uploaded_by, uploaded_at | doc_type ∈ `quotation, consent_form, rental_form, sales_form, sleep_study_form, payment_receipt, invoice, report, challan, job_card_signed, other` |
| `report_sends` | document_id, patient_id, subject_type, subject_id, task_id, sent_at, sent_by, to (`patient`/`doctor`) | Records that a report reached someone. The schedule itself comes from tasks |

## Documents (operations)
`documents`: subject_type (`rental|sale|sleep_study`), subject_id, patient_id, branch, kind, filename, mime, size, data (bytea), uploaded_by. One current file per (record, kind), re-upload replaces. Kinds: rental `rental_agreement`, `rental_consent`; sleep study `sleep_study_agreement`, `sleep_study_form`; sale `sales_form`, `sales_consent`. PDF/JPEG/PNG/WebP/HEIC, 10 MB max. Stored in Postgres so branch scoping and backups cover it.

## Tasks and reminders
`tasks.outcome` is set when a task is done: `follow_up_completed | payment_received | wants_return | extended`.

| Table | Columns | Constraints / notes |
|---|---|---|
| `reminder_rules` | code (unique), subject_type, anchor, schedule jsonb, condition jsonb, assignee, template_code, title, active | See [reminders-spec.md](reminders-spec.md) |
| `tasks` | rule_id, subject_type, subject_id, branch, assigned_to, due_on, title, status, done_by, done_at, snoozed_until, note | status ∈ `open, done, snoozed, cancelled`. **unique(rule_id, subject_type, subject_id, due_on)**: generation is idempotent. Index (branch, assigned_to, status, due_on) |
| `message_templates` | code (unique), body (with `{variables}`), active | Admin-editable |

## Refunds (UI in operations-client)

| Table | Columns | Constraints / notes |
|---|---|---|
| `refunds` | subject_type (`rental`/`sale`), subject_id, patient_id, branch, reason, returned_on, collected_by, problems, deposit_amount, refund_amount, bank_details_enc (bytea), bank_account_last4, status, approved_by, approved_at, rejected_reason, neft_utr, refunded_on, challan_document_id | status ∈ `pending, approved, paid, rejected`. `refund_amount = deposit_amount − Σ deductions`, **CHECK ≥ 0**, computed server-side. Bank details encrypted (account name, number, IFSC, bank); only last 4 stored in clear for lists |
| `refund_deductions` | refund_id, type, amount, note | type ∈ `transport, damage, other`. amount > 0 |

Status flow: `pending` → `approved` → `paid` (needs neft_utr + refunded_on; challan upload expected). `pending` → `rejected`.

## Service (frozen after 5 Dec)

| Table | Columns | Constraints / notes |
|---|---|---|
| `equipment_register` | serial_number, device_type, model, patient_id, sale_id, sold_on, branch, source | **serial_number unique** (future stock join key). device_type ∈ `cpap, bipap, oxygen_concentrator, other`. source ∈ `lifeplus, other_supplier` |
| `service_schedule` | equipment_id, sequence (1 to 4), due_on, status, service_job_id | Generated at sold_on + 6/12/18/24 months for `lifeplus` equipment. unique(equipment_id, sequence) |
| `service_jobs` | equipment_id, patient_id, branch, received_on, faults, work_done, charge, status, signed_copy_document_id, delivered_on | charge computed (see service PLAN), editable with reason. status ∈ `received, in_progress, ready, delivered` |
| `service_job_parts` | service_job_id, part, qty, amount | Spare parts on the invoice |

## Marketing (frozen after 5 Dec)

| Table | Columns | Constraints / notes |
|---|---|---|
| `doctor_availability` | doctor_id, day_of_week (0 to 6) or date, from_time, to_time | One of day_of_week/date required |
| `marketing_visits` | doctor_id, hospital_id, branch, agent_id, scheduled_for, visited_on, status, remark, next_follow_up_on | status ∈ `first_visit, follow_up_visit, converted, in_business` |

## Invariants checked by DB constraint (not just code)

1. `doctor_commissions.rental_id` unique.
2. `payments`: UTR required for UPI/transfer.
3. `refunds.refund_amount ≥ 0`.
4. `tasks` unique(rule_id, subject_type, subject_id, due_on).
5. `equipment_register.serial_number` unique.
6. `leads.source_doctor_id` not null when source = doctor.

## Future compatibility (stock, trials)

Rentals and sales keep `equipment_id → equipment_register`. The stock module will attach to `equipment_register.serial_number` without migrating operations data.
