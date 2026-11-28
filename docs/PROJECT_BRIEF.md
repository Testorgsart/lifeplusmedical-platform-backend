# Life Plus Medical Equipments: Operations Platform (Project Brief)

> **Frozen original brief (Revision 2, 25 Nov 2026), lightly condensed; the stack proposal moved to [architecture.md](architecture.md) and the full domain model to [data-model.md](data-model.md).** Do not edit it to record changes.
> Later changes live in [decisions.md](decisions.md) and **win over this file** where they differ (for example: separate repos instead of a monorepo, refunds inside the Operations interface, nginx + pm2 hosting, roles stored as data).
> Current state of the project: [STATUS.md](STATUS.md). Open items: [open-questions.md](open-questions.md).
> Personal contact details have been removed because this repo is public.

Labels: **DECIDED** is settled. **PROPOSED** is a recommendation that can be challenged. **OPEN** needs an answer from Sarthak or the client POC. **ASSUMPTION** is a reading of the notes that must be validated.

---

## 0. Read this first

**Who leads.** Sarthak S Kumar, freelance tech consultant (Bengaluru), is the architect and technical guide. He prefers terse, concrete output: structured plans, templates, working code. Do not pad. Do not explain what code obviously does.

**What the project is.** A custom operations platform for a medical equipment business with three branches. One backend and one database, with several small task-focused web interfaces (each on its own subdomain) for different teams, plus an admin panel and CXO dashboard for the heads.

**Division of labour (DECIDED).**
- **Sarthak (and Claude Code):** overall architecture, data model, technical requirements (reminders, access control, notifications, file tagging, message preparation, auto-scheduling), guidance from business need to implementation, the **complex components**, code review.
- **Client side (POC Mohammed Zaid and team):** builds the **interfaces, dashboards, forms, pages, fields and content** using Claude (AI-assisted development) in the shared GitHub repos. Provides the business requirements: how screens look and which features the business needs.
- The contract between the two sides is **the API, the data model, and the written technical requirements.** Keep it clean, documented, stable.

**Hard dates (DECIDED).**
| Date | What |
|---|---|
| 25 Nov 2026 | Proposal Revision 2 issued |
| 2 Dec 2026 | **Operations module defined end to end**: architecture, data model, operations interface requirements, operations API |
| 5 Dec 2026 | Client's business input for all remaining modules due (requirements freeze) |
| 15 Dec 2026 | Communication checkpoint |
| 31 Dec 2026 | **Final handover. Hard deadline.** Anything not done is out of scope |
| 1 to 31 Jan 2027 | Support: communication and minor help only. Stock phase scoped in this window |

Late client input does not move 31 Dec; undelivered modules are out of scope. Input after 24 Dec is not guaranteed to be included.

The POC needs about a week to add business input after receiving the technical plan, so architecture + operations spec go to him as early as possible (target 27 Nov).

---

## 1. The client

| | |
|---|---|
| Legal name | Life Plus Medical Equipments |
| Address | 1st Floor, RAAJ Tower (D.No. 2-4-14B3), near City Bus Stand, Udupi, Karnataka 576101 |
| Client POC | Mohammed Zaid (contact details held outside the repo) |
| Branches | Udupi, Mangalore, Shimoga |
| Billing | No GST billing at present |

### Four lines of business
1. **Rentals**: the *machine* only. Consumables that go with it are sold, never rented (sterile, non-transferable).
2. **Buying and selling of equipment**: machines and consumables.
3. **Sleep studies**.
4. **Technical service**: repair and servicing of devices.

(Trials for large hospitals are future-phase; section 12.)

### How work arrives today
- All enquiries for all four lines come in on **one company phone number**. Each is a **lead**.
- Many leads come via a **doctor reference** (matters for commission, 6.6).
- Lead sources: doctor, website, Google, family, others.
- A **separate landline** takes service calls.
- Operations run mainly on **WhatsApp**: a community with groups per branch and per service. Leads are forwarded into groups, refunds announced as messages, service follow-ups from a sheet. **Stay close to this workflow so adoption is easy.**
- **Tally Prime** holds the stock ledger. Stock is out of scope.

### Business domains
Operations (incl. lead management), Stock (future), Refunds, Technical service, Marketing, Trials (future). Finance and HR: "basic involvement", not in scope.

---

## 2. Scope

### In scope (DECIDED)
| # | Module | Target |
|---|---|---|
| 1 | Platform foundation (backend, DB, auth, branch tagging, access control, file upload and tagging, notification and reminder engine, deployment on subdomains) | Start now |
| 2 | **Operations** (enquiry form, lead CRM, payments, doctor commission, report uploads, reminders) | **Defined end to end by 2 Dec** |
| 3 | **Marketing** (doctor and hospital leads, availability, auto-scheduling, branch reports) | By 31 Dec |
| 4 | **Refunds** | By 31 Dec |
| 5 | **Service** (equipment register, service schedule, job cards) | By 31 Dec |
| 6 | **Admin panel and CXO dashboard** | By 31 Dec |

Feature lists are fixed once the POC's business input lands (5 Dec). Additions after that are change requests raised with Sarthak, not built silently.

### Out of scope (DECIDED)
- Stock and trials (future phase).
- Automatic WhatsApp sending (WhatsApp Business API). We **prepare the message text and open a click-to-chat link**; staff send it themselves.
- Auto-generation of quotations, consent and other forms, receipts, invoices, GST invoices, challans. These are **prepared outside and uploaded**, then tagged.
- Online payment collection. Payments are **record-only**.
- Telephony or automatic lead capture. Leads are **typed in by staff**.
- Tally Prime or any accounting integration.
- Import of existing data. Team enters data from go-live.
- Native mobile apps, OTP or SMS login, languages other than English.
- Any work after 31 Dec 2026 beyond communication and minor help.

---

## 3. Solution shape

### Interfaces (each on its own subdomain; names TBD)
| Interface | Used by | Purpose |
|---|---|---|
| Enquiry form | Staff taking enquiry calls | Add an enquiry in under a minute |
| Operations CRM | Operations team, branch heads | Leads, follow-ups, reminders, payments, reports, doctor commission |
| Marketing CRM | Marketing agents | Doctor leads, availability, visit schedule, branch reports |
| Refunds | Pickup staff, approvers | Record returns and bank details, approve, record refund |
| Service | Service team | Equipment register, service due list, job cards |
| Admin panel + CXO dashboard | Heads of the business | CRUD on all data, user and access management, key numbers |

All are **mobile-friendly web apps**. No native apps. English only.

### Users, branches, access (DECIDED)
- Each user has **credentials** (username and password; no OTP).
- Each user is **tagged to a branch**: Udupi, Mangalore, Shimoga, or All.
- Each user has **per-interface access**, managed from the admin panel along with branch tags.
- Marketing data is **separate per branch**.
- **Enforce branch scoping and access on the server.** Never rely on the UI hiding things.

### Architecture principles (PROPOSED)
- One server backend, one database.
- Reminder logic is **data-driven rules** that generate **tasks**; adding a rule should be a row, not a deploy.
- Sensitive data (patient health info, bank details) protected from day one.
- The API is explicit and documented (OpenAPI) with typed schemas, because the client team builds UIs with AI tools.

---

## 4. Roles and permissions (PROPOSED; validate with POC)

| Role | Interfaces | Branch scope |
|---|---|---|
| Head / CXO | All, incl. admin and dashboard | All |
| Branch head | Operations, marketing view, refunds view, service view | Own branch |
| Operations executive | Enquiry form, Operations CRM | Own branch |
| Marketing agent | Marketing CRM | Own branch |
| Service technician | Service | Own branch |
| Refund pickup staff | Refunds (create return only) | Own branch |
| Refund approver | Refunds (approve, record) | Own branch or All |

Permissions = interface access × branch scope × action (view, create, edit, delete, approve). Admin creates users, sets branch, sets access, deactivates. Every create, update, delete, approval and bank-detail view is audit-logged.

---

## 5. Domain model (original draft; finalised version in [data-model.md](data-model.md))

Conventions: UUID keys, created_at/updated_at/created_by, soft delete where history matters, branch on every operational row.

- **Core:** branches, users, user_interface_access, audit_log, patients, doctors, hospitals.
- **Operations:** leads (phone, name, area, device, type `sleep_study|rental|sale|technical_service`, source `doctor|website|google|family|other`, source_doctor_id, branch, status, assigned_to, next_follow_up_on, converted_at, patient_id), lead_events, branch_head_details, sleep_studies, rentals, sales, quotations (uploaded documents), payments (kind, amount, mode `cash|upi|transfer|challan|cheque|other`, utr required for upi/transfer, challan_ref, received_on, received_by, period, ref, patient, branch), doctor_commissions (unique per rental, fixed amount, due/paid), documents (file, doc_type, tags), reports (document, patient, ref, due_on, sent_at, sent_by).
- **Tasks and reminders:** reminder_rules, tasks (unique(rule_id, subject_id, due_on)), message_templates.
- **Refunds:** refunds (rental or sale, reason, returned_on, collected_by, problems, deposit, deductions list, computed refund_amount, encrypted bank details, status `pending|approved|paid|rejected`, approver, NEFT UTR, refunded_on, challan document).
- **Service:** equipment_register (unique serial number, device type, model, patient, sale, sold_on, branch, source `lifeplus|other_supplier`), service_schedule (sequence 1 to 4, due_on, status), service_jobs / job cards (faults, work done, spare parts, charge 0/600/1500, signed copy).
- **Marketing:** doctor_availability, marketing_visits (status `first_visit|follow_up_visit|converted|in_business`, remark, next_follow_up_on).

Invariants: one doctor commission per rental, ever; UTR required for UPI/transfer; branch scoping on every query; refund_amount = deposit minus sum(deductions), never negative.

---

## 6. Operations module

### 6.1 Enquiry capture
Fields: phone, name, area, device, **type** (sleep study, rental, sale, technical service), **lead source** (doctor, website, Google, family, others). Typed by staff on the enquiry form. Creates a lead. If source is doctor, link the doctor.

### 6.2 Lead management
- Lead list and detail, filterable by branch, type, status, source, assignee, follow-up date.
- Categories: sleep study, rental, sale, technical service.
- Statuses: converted, needs follow-up, not interested, plus others. **OPEN: finalise** (proposal: `new`, `contacted`, `follow_up`, `quoted`, `scheduled`, `converted`, `not_interested`, `lost`).
- Log notes and calls. Follow-up notifications depend on status and next follow-up date.

### 6.3 Branch head step
| Type | Details recorded |
|---|---|
| Sleep study | precise location, price, schedule (appointment time) |
| Sale | precise location, machine description, sale pricing, schedule |
| Rental | precise location, machine description, rental price, deposit, schedule |

### 6.4 Sale: quotation
Prepared outside, **uploaded and tagged** to the lead. Then send it and follow up for conversion.

### 6.5 Customer onboarding (all uploaded, not generated)
| Type | Documents |
|---|---|
| Sleep study | consent form, sleep study form, payment receipt (**payment same day; receipt sent next morning**) |
| Rental | consent form, rental form, payment receipt (deposit + rent) |
| Sale | consent form, sales form, payment receipt, invoice |

Every upload is tagged to patient, lead, team, and uploader.

### 6.6 Payments and doctor commission
- Record-only: amount, mode, UTR (UPI/transfer) or challan details.
- Sleep studies and rentals get monthly or regular receipts; sales and technical service a one-time receipt.
- **Rent is collected at the start of the month.**
- **Doctor commission:** rentals only, based on the **first month's rent**, **fixed** amount, paid **once** per rental, tracked per doctor (due, paid). OPEN: fixed per doctor or global?

### 6.7 Customer service flows (working notes)
- **Sleep study:** call next morning; send reports at the mentioned time; send payment receipt; call again after 2 to 3 days (potential rental/sale lead).
- **Rental:** call next morning; send reports (day 1, 2, 3 and every 15th day); daily reminders and calls for the last 6 days of tenure (continue or end; payment reminder); for long rentals, convince towards purchase.
- **Sale:** call next morning; send reports (day 1, 2, 3 and every 15th day); service reminder every 6 months.

### 6.8 Reports
Machine analysis reports are **uploaded as PDFs per patient** and sent to the customer. Doctors also receive reports.

### 6.9 Doctor communication
Doctors send enquiries; Life Plus sends them reports.

---

## 7. Reminders and notifications

### Confirmed rules
| Area | Rule |
|---|---|
| All leads | Follow-up notification based on status and follow-up date |
| Rental | Daily alert for the **last 6 days of tenure**: continue or end? |
| Rental reports | Day **1, 2, 3 and every 15th day** |
| Sleep study | Call next morning, and again after 2 to 3 days |
| Sale | Service reminder every 6 months for 2 years |
| Technical service | Lead notification only in this phase |

### Ambiguities (ASSUMPTION)
- Last 6 days: `end_date - 6` through `end_date - 1`; confirm whether end date is included.
- Day 1, 2, 3 and every 15th day: days 1, 2, 3, then 15, 30, 45 from rental start; confirm.
- Sleep study 2 to 3 days: due +2, overdue after +3.
- Service every 6 months for 2 years: at 6, 12, 18, 24 months from sale. After 24 months service is paid.
- Not yet confirmed as automated: call next morning for rentals and sales; sale report schedule; payment reminder wording; convince-to-buy call.

### Engine design (PROPOSED)
Rules (subject type, anchor, offsets/recurrence, assignee strategy, template) generate tasks idempotently (`unique(rule_id, subject_id, due_on)`); daily job plus regeneration when anchors change; staff see My Tasks (today, overdue, upcoming); in-system staff alerts only; Asia/Kolkata.

### Message preparation (DECIDED: click-to-chat)
- Build text from a template, return `https://wa.me/91XXXXXXXXXX?text=<urlencoded>`. Staff tap and send.
- Click-to-chat **cannot attach files**. Reports: staff attach manually, or the message carries a secure expiring link. **OPEN.**
- Normalise phone numbers (strip spaces, add 91).
- Templates are admin-editable data.

---

## 8. Refunds module
- Applies to **rentals** (security deposit) and **sales**; not sleep studies.
- Rental flow: tenure ends → equipment picked up → inspected → refund by **NEFT, minimum 2 working days**.
- **Bank details** captured on the day of return by the collector, in their own interface (previously a WhatsApp group).
- Deductions: transport, damage, other.
- Approval by the relevant team person.
- **NEFT happens outside the system**; the system records amount, date, UTR; challan uploaded.
- Prepare the same WhatsApp message used today (patient, reason, bank details, returned on, refund amount, refunded on, problems, challan).
- Bank details **encrypted at application level**, masked in lists, viewable only by approvers, every view audit-logged.
- Pickup screen: mobile, one screen: patient, reason, returned on, bank details, problems, deductions with notes.

---

## 9. Technical service module
- Equipment **sold by Life Plus**: service every 6 months for 2 years, free. After 2 years: **600 INR** (CPAP/BiPAP). **Other supplier**: **1,500 INR** (CPAP/BiPAP). Spare parts on the service invoice.
- Job flow: patient brings device → service person records details and faults → job card → after service the patient checks, **signs**, takes the device.
- Platform: minimal equipment register by serial number (not the stock module); job card with signed copy uploaded; service landline calls entered as technical service leads.
- Pricing: lifeplus within 24 months → 0; lifeplus after → 600; other_supplier → 1,500 (CPAP/BiPAP). Other device types: OPEN.

---

## 10. Marketing module
- Separate data per branch. Hospitals grouped by region; doctors under each.
- Visit schedule for agents: hospital, doctor, time available. Doctor availability by day and/or date.
- **Auto-scheduling** from availability and location; follow-up visit about every 2 weeks per doctor.
- Doctor lead fields: visited by, name, designation, timings, status, visited on, remark. Statuses: `first_visit`, `follow_up_visit`, `converted`, `in_business`.
- Branch-wise marketing report. No GPS check-in. No import.
- Heuristic (PROPOSED): doctors due (last visit + 14 days), grouped by hospital and day availability, greedy fit into windows; agent can edit.

---

## 11. Admin panel and CXO dashboard
- Full CRUD on all data, search, filters, **Excel export**.
- User management: credentials, branch, per-interface access.
- CXO dashboard metrics (candidates): leads by line/source/branch and conversion; active rentals and ending soon; payments by mode/month; commission due/paid; refunds pending/completed; service due/overdue; marketing visits and doctor funnel.
- Provide **read-only aggregate endpoints**.

---

## 12. Future phase (do not build; keep compatible)
- **Stock:** serial number is the main reference; purchase orders with HSN/serial and quantity; Tally Prime today; location, status (in stock, sold, on rent, on trial), type (new, rental, faulty). Consumables are sold, not rented.
- **Trials:** hospitals; machine + hose + mask on trial, leak port sold.
- `equipment_register.serial_number` is the join key for stock: unique, indexed; keep `equipment_id` on rentals and sales.

---

## 13. Security, privacy, operations
- Patient health information and bank details are sensitive. Life Plus owns consent compliance; we build technical safeguards.
- TLS everywhere; argon2id; cookies HttpOnly, Secure, SameSite=Lax on the parent domain; CSRF protection on writes.
- Server-side authorisation on every endpoint (interface access + branch scope).
- Encrypt bank details at application level (key outside the DB); mask by default.
- Audit log on writes, approvals, sensitive reads.
- Uploads: PDF and images, size limit (OPEN, propose 10 MB), content-type validation, private storage, authorised or short-lived signed URLs.
- Hosting in India; daily backups with tested restore; file retention policy (OPEN).
- Rate-limit login; lock after repeated failures. No PII in logs.

---

## 14. Delivery plan
- **Phase A (by 2 Dec):** architecture, data model, operations spec, reminders spec, RBAC, operations OpenAPI, requirements for POC, decisions log, open questions. Share architecture + operations + POC requirements early.
- **Phase B (3 to 31 Dec):** marketing, refunds, service, admin and dashboard; complex components built by Sarthak/Claude Code: reminder engine, access control, file upload/serving, message preparation, marketing auto-scheduler, service schedule and pricing, refund calculation and bank-detail encryption, dashboard aggregates. Weekly POC check-ins; code review of client PRs.
- **Phase C:** 31 Dec handover; January support.
- **Done means:** scope covered; branch scoping verified with two users in different branches; reminder rules shown with example dates; tested with sample data (no real patient data in repos); client sign-off (deemed accepted after 3 days of silence).

---

## 15. Working agreements
- All code, reviews and questions through GitHub. Small commits, clear messages.
- Client-facing docs plain and non-technical.
- **Do not invent business rules.** Unknown → [open-questions.md](open-questions.md), ask Sarthak.
- **Do not widen scope.** New requirements are change requests.
- **Keep it simple.** One backend, one DB. No speculative abstractions.
- **Write for the client team:** explicit contracts, typed schemas, example requests/responses, short "how to build this screen" notes.
- **Never commit secrets or real patient data.**
- **Money and commercial terms are not in these repos.**
- Ask Sarthak before changing a DECIDED item or sharing anything outside `docs/`.

---

## Appendix A: original working notes

**Operations:** Enquiry (phone, name, area, device, type, source) → lead sent to group → branch head contacts (sleep: location, price, schedule; sale: location, machine, pricing, schedule; rental: location, machine, rent, deposit, schedule) → if sale: quotation, send, follow up → onboarding (sleep study: consent, form, receipt next morning; rental: consent, form, receipt for deposit + rent; sale: consent, form, receipt, invoice) → customer service (sleep study: call next morning, reports, receipt, call in 2 to 3 days; rental: call next morning, reports day 1, 2, 3 and every 15th day, daily reminders for last 6 days of tenure, convince long rentals to buy; sale: call next morning, reports day 1, 2, 3 and every 15th day, service reminders every 6 months) → doctor communication (enquiries; reports sent to doctors).

**Pending then:** stock, marketing, technical service. **Finance and HR:** basic involvement. **Other:** new customers or anyone with doubts is sent videos.
