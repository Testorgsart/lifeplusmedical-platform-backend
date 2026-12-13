# Backend plan: lifeplusmedical-platform-backend

The single API and database behind all five interfaces. Owner: Sarthak (+ Claude Code). System design: [docs/architecture.md](docs/architecture.md).

## Build order and status

- [x] **1. Foundation**: Fastify + zod + OpenAPI export, Drizzle schema (users, roles, user_roles, sessions, audit_log), login/logout/me, lockout, CSRF origin guard, `requirePermission`, `branchScope`, error format, seed script, pm2 + nginx samples
- [ ] **2. Admin: users and roles**: needed before anyone but the seeded admin can log in
- [ ] **3. Master data**: patients, doctors, hospitals (minimal CRUD + search)
- [ ] **4. Leads**: enquiry create, duplicate-phone check, list/filter, detail, status, assign, notes/calls, branch-head details, convert → patient + rental/sale/sleep study
- [ ] **5. Tasks engine**: rules + generator + daily pass + My Tasks endpoints ([docs/reminders-spec.md](docs/reminders-spec.md))
- [ ] **6. Documents** (not built: `documents:*` permissions exist, no endpoints): S3 upload with type sniffing, tagging, signed download URLs
- [ ] **7. Payments + doctor commission**
- [ ] **8. Message preparation**: templates, phone normalisation, wa.me links
- [ ] **9. Refunds**: pickup create, deductions, approval, NEFT record, bank-detail encryption + audit
- [ ] **10. Service**: equipment register, schedule, job cards, pricing (after 5 Dec input)
- [ ] **11. Marketing**: doctors/hospitals/availability, visits, auto-scheduler (after 5 Dec input)
- [ ] **12. Dashboard aggregates + Excel export**
- [ ] **13. Production**: server, nginx, TLS, pm2, managed Postgres, backups + tested restore

Steps 2–9 are the operations scope to define by 2 Dec and build in early December.

## Endpoints (planned)

`✓` = built. Permissions per [docs/rbac.md](docs/rbac.md). Every list is branch-scoped.

### Auth / system
| ✓ | Method | Path | Permission |
|---|---|---|---|
| ✓ | POST | `/api/auth/login` | public |
| ✓ | POST | `/api/auth/logout` | any |
| ✓ | GET | `/api/auth/me` | any |
| ✓ | GET | `/api/health` | public |

### Admin
| | Method | Path | Permission |
|---|---|---|---|
| | GET/POST | `/api/admin/users` | admin.users |
| | PATCH | `/api/admin/users/:id` (name, branch, active, roles) | admin.users |
| | POST | `/api/admin/users/:id/reset-password` | admin.users |
| | GET/POST/PATCH | `/api/admin/roles` · `/api/admin/roles/:id` | admin.users |
| | GET | `/api/admin/permissions` (fixed list, grouped by interface) | admin.users |
| | GET/PATCH | `/api/admin/reminder-rules`, `/api/admin/message-templates` | admin.data |
| | GET | `/api/admin/audit-log` | admin.data |
| | GET | `/api/admin/export/:entity.xlsx` | admin.data |

### Leads and enquiry
| | Method | Path | Permission |
|---|---|---|---|
| | GET | `/api/leads/check-phone?phone=` → open leads with that phone | enquiry.create |
| | POST | `/api/leads` | enquiry.create |
| | GET | `/api/leads?status=&type=&source=&assignedTo=&followUpFrom=&followUpTo=&q=` | leads.view |
| | GET | `/api/leads/:id` (with details, events, documents, payments, open tasks) | leads.view |
| | PATCH | `/api/leads/:id` (status, next_follow_up_on, assigned_to) | leads.edit (+ leads.assign for assigned_to) |
| | PUT | `/api/leads/:id/details` (branch-head step) | leads.edit |
| | POST | `/api/leads/:id/events` (note, call) | leads.edit |
| | POST | `/api/leads/:id/convert` → patient + rental/sale/sleep study | leads.edit |
| | GET | `/api/doctors?q=` (search for the lead source picker) | enquiry.create or leads.view or marketing.view |

### Customers
| | Method | Path | Permission |
|---|---|---|---|
| | GET | `/api/patients`, `/api/patients/:id` | leads.view |
| | GET/PATCH | `/api/rentals`, `/api/rentals/:id` (extend = new end_date, end) | leads.view / leads.edit |
| | GET/PATCH | `/api/sales`, `/api/sales/:id` | leads.view / leads.edit |
| | GET/PATCH | `/api/sleep-studies`, `/api/sleep-studies/:id` (mark done) | leads.view / leads.edit |

### Money
| | Method | Path | Permission |
|---|---|---|---|
| | GET/POST | `/api/payments` | payments.view / payments.record |
| | GET | `/api/commissions?status=&doctorId=` | commission.view |
| | POST | `/api/commissions/:id/pay` | commission.pay |

### Documents, reports, messages, tasks
| | Method | Path | Permission |
|---|---|---|---|
| | POST | `/api/documents` (multipart: file, doc_type, tags) | documents.upload |
| | GET | `/api/documents?leadId=&patientId=&subjectType=&subjectId=` | documents.view |
| | GET | `/api/documents/:id/url` → 5-min signed URL | documents.view |
| | POST | `/api/report-sends` | documents.upload |
| | POST | `/api/messages/prepare` `{ template, subjectType, subjectId }` → `{ text, url }` | leads.view or refunds.view |
| | GET/POST | `/api/tasks…` (see reminders spec) | tasks.view |

### Refunds
| | Method | Path | Permission |
|---|---|---|---|
| | GET | `/api/refunds/candidates?q=` (ended/ending rentals and sales to pick from) | refunds.create |
| | POST | `/api/refunds` (with deductions + bank details) | refunds.create |
| | GET | `/api/refunds`, `/api/refunds/:id` (bank details masked) | refunds.view |
| | GET | `/api/refunds/:id/bank-details` (audit-logged) | refunds.bank_details.view |
| | POST | `/api/refunds/:id/approve` · `/reject` | refunds.approve |
| | POST | `/api/refunds/:id/paid` `{ neft_utr, refunded_on, challan_document_id }` | refunds.record_payment |

### Service, marketing, dashboard
Defined after 5 Dec input. Draft lists: the PLAN.md of the matching interface repo.

## Commands

```
pnpm dev            # API on :3000, docs at /api/docs
pnpm db:generate    # SQL migration from schema changes (commit ./drizzle)
pnpm db:migrate
pnpm db:seed        # default roles + admin from ADMIN_USERNAME/ADMIN_PASSWORD
pnpm openapi        # writes openapi.json, commit it with every route change
pnpm typecheck
```

## Changelog

| Date | Change |
|---|---|
| 28 Nov 2026 | Repo created. Foundation built and verified against Postgres 17: login, `/me`, logout, lockout after 5 failures, CSRF origin rejection |
| 12 Dec 2026 | Rebuilt operations scope (steps 2 to 5, 7 to 9): admin users/roles/audit, doctors/hospitals, leads + convert, customers, task engine + daily pass, message templates and `wa.me` preparation, payments with receipt numbers, doctor commissions, refunds with AES-256-GCM bank details. `pnpm exec tsx scripts/smoke.ts` checks the whole flow, including branch isolation |
| 13 Dec 2026 | Operations brief (D13): `PUT/GET /api/documents`, `POST /api/rentals/:id/return`, `PUT /api/rentals/:id/bank-details`, `GET /api/returns`, `GET /api/returns/report.csv`, `POST /api/sales/:id/service-done`, `GET /api/dashboard/operations`; tenure, machine, serial, remarks on rentals/sales/sleep studies; task `outcome`; lead `latestNote`. Migration 0004. Smoke test covers all of it |
| 13 Dec 2026 | Sleep study age/weight/height, rental accessory charges (`accessories`), payment kind `accessories`. Migration 0005 |
