# Decisions

Newest at the bottom. Each entry: what was decided, why, and who decided. A decision here **overrides the original brief**. To reverse one, add a new entry. Don't edit old ones.

### D1. Separate repos: one backend, one per interface (28 Nov 2026, Sarthak)
Six repos: `lifeplusmedical-platform-backend`, `-enquiry-client`, `-operations-client`, `-marketing-client`, `-service-client`, `-admin-interface`. Replaces the monorepo in the brief.
**Why:** each client-side builder owns one interface without touching the others. Reviews stay small.
**Cost:** no shared package. The contract is shared through the committed `openapi.json` plus generated types (D5).

### D2. Refunds live in the Operations interface (28 Nov 2026, Sarthak)
No separate refunds interface. Pickup staff and approvers use `operations-client`, and their roles limit what they see (pickup staff only get the pickup screen).
**Why:** refunds follow from rentals and sales, which operations already owns. One less app.

### D3. Stack (28 Nov 2026, Sarthak)
API: TypeScript, Fastify 5, zod, Drizzle, PostgreSQL. Interfaces: React, Vite, TypeScript, Tailwind, react-router, openapi-fetch.
**Why:** one language. zod gives validation and OpenAPI from the same schema. Plain static SPAs are easy to host and easy for AI-assisted builders.

### D4. Hosting: one server, nginx + pm2, managed Postgres (28 Nov 2026, Sarthak)
nginx serves each interface's static build on its subdomain and proxies `/api/` to the API. pm2 runs the API as a single instance. Postgres is managed (Neon, Supabase or RDS; provider still OPEN); only `DATABASE_URL` changes between providers. Files go to an S3-compatible bucket. Replaces Docker Compose from the brief.
**Why:** this is Sarthak's preferred deployment. Same-origin `/api` on every subdomain removes CORS entirely.

### D5. Contract = committed `openapi.json` + generated client (28 Nov 2026, Sarthak)
The backend generates `openapi.json` from route schemas and commits it. Interface repos generate `src/api/schema.d.ts` from the sibling backend checkout with `pnpm gen:api`. System-wide docs live in the backend repo's `docs/`. Each interface repo has its own `PLAN.md`.

### D6. Sessions in Postgres, cookie on the parent domain (28 Nov 2026, Sarthak)
Opaque random token in an HttpOnly cookie; the DB holds only its sha256. CSRF guard: SameSite=Lax plus an Origin allowlist on writes. No JWT.
**Why:** sessions can be revoked instantly (deactivate user, logout), the setup is simple, and one login covers every subdomain.

### D7. Roles are data, permissions are code (28 Nov 2026, Sarthak)
`roles(name, permissions[])` and `user_roles`, both editable in admin. The permission strings are a fixed list in `src/auth/permissions.ts`. Interface access is derived from permissions. Replaces `user_interface_access` from the brief.
**Why:** admins can reshape roles without a deploy, while every endpoint still checks one well-known string.

### D8. Branch is an enum, not a table (28 Nov 2026, Sarthak)
`branch` enum `udupi | mangalore | shimoga`; `null` on a user means All.
**Why:** three fixed branches, and an enum keeps the scoping checks trivial. Adding a branch is a migration.

### D9. Repos are public in the `Testorgsart` GitHub org (28 Nov 2026, Sarthak)
Consequence: no secrets, no real patient data, no personal contact details, and no commercial terms in any repo, ever. `.env` files are gitignored; only `.env.example` is committed.

### D10. Context is kept in the repos and updated with every change (28 Nov 2026, Sarthak)
Each repo has `CLAUDE.md` (stable rules) and `PLAN.md` (scope, screens, API needs, status, changelog). Project-wide status lives in `docs/STATUS.md` here. Any change updates the affected docs **in the same commit**. Rule text: see the "Keep context current" section in every `CLAUDE.md`.

### D11. Repo naming: `<company>-<domain>-<component>` (28 Nov 2026, Sarthak)
Company slug `lifeplusmedical`. Frontends end in `-client`, except the admin panel (`-admin-interface`). The backend is `-platform-backend`.

### D12. Permission strings use `resource:action` notation (12 Dec 2026, Sarthak)
`leads:read`, `leads:write`, `payments:write`, `admin:roles` ... replaces the dotted names (`leads.view`) from the first draft of `rbac.md`. Operations permissions are `leads`, `customers`, `payments`, `documents`, `tasks`, `refunds`, `commission`; admin has `admin:users|roles|audit|templates|reminder_rules` and `dashboard:view`. Marketing and service permissions return when those modules are specified.
**Why:** one consistent shape, and finer admin permissions (roles, audit, templates, reminder rules are separate).

### D13. Operations refinement: one task series, one refund record (13 Dec 2026, Sarthak)
From the operations brief (13 Dec). (1) A rental has a **tenure** (`15_days` or `1_month`); one payment per tenure; the end of each tenure is when the next payment is due. The follow-up tasks (3, 2, 1 days before the tenure ends) are the payment follow-up: one series, not two. "Payment received" or "Extended rental" on such a task extends the rental by one tenure and plans the next round. (2) A machine **return** ends the rental (`status = returned`, original data kept) and raises one row in `refunds`; the refund status shown to operations is derived (no row = not applicable, `pending`/`approved` = pending, `paid` = processed). The approval chain is unchanged. (3) Bank details are collected when a rental with a deposit is converted, encrypted on the rental, and copied to the refund at return. (4) A rent payment's `period` is the first day of the tenure it pays for (no longer first of month). (5) Sales service is every 6 months from the sale, then from each completed service.
**Why:** matches the company's actual process and avoids a second refund record. **Open:** Q23 to Q26.
