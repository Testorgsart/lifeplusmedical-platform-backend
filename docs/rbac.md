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
2. **Permission**: handler declares `requirePermission('resource:action')`.
3. **Branch**: queries filter on `branch = user.branch` unless the user is All. Creating a row in another branch is rejected.

UI hiding is a convenience only. Never assume the UI has filtered anything.

## Permissions

Notation is `resource:action` (decision D12). Marketing and service permissions return when those modules are specified.

| Interface | Permission | Allows |
|---|---|---|
| enquiry | `enquiry:create` | Create a lead from the enquiry form; check duplicate phone; search doctors |
| operations | `leads:read` / `leads:write` | Read leads / change status, notes, branch-head details, convert a lead, add doctors and hospitals |
| | `leads:assign` | Assign or reassign leads |
| | `customers:read` / `customers:write` | Read / edit patients, rentals, sales, sleep studies (extend or end a rental, mark a study done) |
| | `payments:read` / `payments:write` | Read / record payments |
| | `documents:read` / `documents:upload` | Reserved: documents endpoints are not built yet |
| | `tasks:read` / `tasks:write` | See tasks / complete, snooze or cancel them |
| | `refunds:read` | Refund list (bank details masked) |
| | `refunds:request` | Pickup: record a return with deductions and bank details |
| | `refunds:approve` | Approve, reject, record the NEFT payment, view full bank details (audit-logged) |
| | `commission:read` / `commission:pay` | See doctor commissions / mark paid |
| | `returns:report` | Download the daily return report (CSV, includes bank details; each download is audit-logged) |
| admin | `admin:users` | Users: create, edit, deactivate, reset password |
| | `admin:roles` | Roles and their permissions |
| | `admin:audit` | Audit log |
| | `admin:templates` | WhatsApp message templates |
| | `admin:reminder_rules` | Reminder rules |
| | `dashboard:view` | Reserved for the CXO dashboard |

Adding a permission is a code change (in `permissions.ts` + the handler + this table). Assigning permissions to roles is data (done in admin).

## Default roles (seeded by `pnpm db:seed`)

| Role | Permissions | Typical branch |
|---|---|---|
| Head / CXO | all | All |
| Branch head | everything operational except `commission:pay`, plus `refunds:approve`, `dashboard:view` | Own |
| Operations executive | enquiry, leads read/write, customers, payments, documents, tasks, `refunds:read`, `refunds:request` | Own |
| Refund pickup staff | `refunds:request` | Own |
| Refund approver | `refunds:read`, `refunds:approve`, `documents:upload` | Own or All |

Role names are PROPOSED until the POC confirms them (open question 3). The exact lists are in `src/auth/permissions.ts`.

## Writing a handler (backend)

```ts
r.get('/api/leads', {
  preHandler: requirePermission('leads:read'),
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
