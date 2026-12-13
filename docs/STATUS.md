# Project status

**Read this first in every session.** It's the one place that says where the whole project stands. Update it whenever anything changes in any repo (rule: "Keep context current" in each `CLAUDE.md`).

Last updated: **12 Dec 2026**

## Milestones

| Date | Milestone | State |
|---|---|---|
| 27 Nov | Architecture + operations plan to POC | **Late**: repos and plans ready 28 Nov; share now |
| 2 Dec | Operations defined end to end (architecture, data model, ops interface requirements, ops API) | In progress |
| 5 Dec | POC business input for all other modules (requirements freeze) | Waiting on POC |
| 15 Dec | Communication checkpoint | — |
| 31 Dec | Final handover (hard) | — |

## Repos

| Repo | Owner | State | Next |
|---|---|---|---|
| 13 Dec 2026 | backend | Sleep study `age`, `weight_kg`, `height`; rental `accessories` charges; payment kind `accessories`. Migration 0005 | Zaid + Claude Code |
| [platform-backend](../PLAN.md) | Sarthak | Operations API built (admin, leads, customers, tasks, payments, commissions, refunds, messages); 20 tables. Documents, service, marketing, dashboard not built | Documents upload, receipt PDF, quotation |
| [enquiry-client](https://github.com/Testorgsart/lifeplusmedical-enquiry-client/blob/main/PLAN.md) | Client team (TBD) | Enquiry form built (duplicate-phone warning, doctor search, draft saving) | Note field needs an API field |
| [operations-client](https://github.com/Testorgsart/lifeplusmedical-operations-client/blob/main/PLAN.md) | Client team (TBD) | Tasks, leads, convert, customers, payments + receipt, commission, refunds built. No documents/reports (API not built) | Documents, assignee list for non-admins |
| [marketing-client](https://github.com/Testorgsart/lifeplusmedical-marketing-client/blob/main/PLAN.md) | Client team (TBD) | Skeleton + draft plan | Waits on 5 Dec input |
| [service-client](https://github.com/Testorgsart/lifeplusmedical-service-client/blob/main/PLAN.md) | Client team (TBD) | Skeleton + draft plan | Waits on 5 Dec input |
| [admin-interface](https://github.com/Testorgsart/lifeplusmedical-admin-interface/blob/main/PLAN.md) | Client team (TBD) | Users, roles, templates, reminder rules, audit log built | Date filter on audit log, permission descriptions |

## Blocking questions right now

Q2 lead statuses · Q4a–c reminder ambiguities · Q5 report delivery · Q6 commission amount · Q16 who builds what · Q17–19 enquiry/rental details. Full list: [open-questions.md](open-questions.md).

## Changelog (newest first)

| Date | Repo | Change | By |
|---|---|---|---|
| 13 Dec 2026 | backend | Operations brief: rental tenure, return + refund, return report CSV, documents upload, service reminders, ops dashboard counts, quotation variables. Migration 0004. **Breaking for clients:** rent `period` is now the tenure's first day (not first of month); `RENTAL_END_CHECK` is 3 days; rentals have status `returned`. Decision D13, Q23 to Q27 | Zaid + Claude Code |
| 12 Dec 2026 | operations, admin, enquiry clients | Operations screens built against the new API; see each repo's PLAN.md "API needs" | Zaid + Claude Code |
| 12 Dec 2026 | backend | **Breaking vs the 28 Nov draft:** permissions are now `resource:action` (D12). Operations endpoints, task engine and refunds built. Clients must run `pnpm gen:api` | Zaid + Claude Code |
| 28 Nov 2026 | all | Six repos created. Backend foundation (auth, RBAC, sessions, OpenAPI). Interface skeletons. System docs: architecture, data model, RBAC, reminders, API conventions, decisions, open questions | Sarthak + Claude Code |
