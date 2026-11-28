# Access control (RBAC + branch scoping)

Status: **v1, built** in [`src/auth/`](../src/auth). Default role names are PROPOSED until the POC confirms them (open question 3).

## Model

```
user ── branch (udupi | mangalore | shimoga | null = All)
  └── roles[] ── permissions[]   (roles are DB rows, editable in admin)
                    └── fixed list in src/auth/permissions.ts
interfaces a user can open = interfaces that own at least one of their permissions
```

Three checks, all on the server, on every request:
1. **Logged in**: valid, unexpired session; user active.
2. **Permission**: handler declares `requirePermission('x.y')`.
3. **Branch**: queries filter on `branch = user.branch` unless the user is All. Creating a row in another branch is rejected.

UI hiding is a convenience only. Never assume the UI has filtered anything.

## Permissions

| Interface | Permission | Allows |
|---|---|---|
| enquiry | `enquiry.create` | Create a lead from the enquiry form; search doctors for the source |
| operations | `leads.view` | List and read leads, patients, rentals, sales, sleep studies |
| | `leads.edit` | Change status, notes, branch-head details; convert a lead |
| | `leads.assign` | Assign or reassign leads |
| | `payments.view` / `payments.record` | Read / record payments |
| | `documents.view` / `documents.upload` | Download / upload tagged documents |
| | `commission.view` / `commission.pay` | See doctor commissions / mark paid |
| | `tasks.view` | My Tasks: see, complete, snooze own and branch tasks |
| | `refunds.create` | Pickup screen: record a return with bank details and deductions |
| | `refunds.view` | Refund list (bank details masked) |
| | `refunds.approve` | Approve or reject |
| | `refunds.record_payment` | Record NEFT (UTR, date), attach challan |
| | `refunds.bank_details.view` | See full bank details (audit-logged per view) |
| marketing | `marketing.view` / `marketing.edit` | Doctors, hospitals, availability, visits, schedule |
| service | `service.view` / `service.edit` | Equipment register, service due list, job cards |
| admin | `admin.users` | Users, roles, branch tags, deactivate, reset password |
| | `admin.data` | CRUD on all data, Excel export, message templates, reminder rules |
| | `dashboard.view` | CXO dashboard aggregates |

Adding a permission is a code change (in `permissions.ts` + the handler + this table). Assigning permissions to roles is data (done in admin).

## Default roles (seeded by `pnpm db:seed`)

| Role | Permissions | Typical branch |
|---|---|---|
| Head / CXO | all | All |
| Branch head | enquiry.create, leads.*, payments.*, documents.*, commission.view, tasks.view, refunds.view, marketing.view, service.view, dashboard.view | Own |
| Operations executive | enquiry.create, leads.view/edit, payments.*, documents.*, tasks.view | Own |
| Marketing agent | marketing.* | Own |
| Service technician | service.*, documents.upload | Own |
| Refund pickup staff | refunds.create | Own |
| Refund approver | refunds.view/approve/record_payment/bank_details.view, documents.upload | Own or All |

Refund pickup staff open the **Operations** interface but see only the pickup screen (the interface shows screens by permission).

## Writing a handler (backend)

```ts
r.get('/api/leads', {
  preHandler: requirePermission('leads.view'),
  schema: { tags: ['leads'], querystring: LeadQuery, response: { 200: LeadList } },
}, async (req) => {
  const scope = branchScope(req.user!);           // null = All
  return db.select().from(leads).where(and(
    scope ? eq(leads.branch, scope) : undefined,
    req.query.status ? eq(leads.status, req.query.status) : undefined,
  ));
});
```

Rules:
- Every route except `/api/auth/login` and `/api/health` has a `requirePermission`.
- Every read and write of an operational table applies `branchScope`. On create, `branch` = user's branch; All users must pass a branch explicitly.
- Fetch-by-id applies the branch filter too: return 404 (not 403) for another branch's row, so its existence is not revealed.
- Audit: create, update, delete, approve and `view_sensitive` go to `audit_log`.

## Verification (definition of done)

For each module, test with at least two users in different branches: user A cannot list, read, edit or create user B's branch rows, and an All user sees both.
