# lifeplusmedical-platform-backend

The single API + Postgres database for the Life Plus Medical Equipments operations platform. Five interface repos (enquiry, operations, marketing, service, admin) call it. **This repo also holds the system-wide docs**, so it is the project's source of truth.

## Start every session by reading
1. `docs/STATUS.md`: where the whole project stands.
2. `PLAN.md`: this repo's build order, endpoints, status.
3. As needed: `docs/architecture.md`, `docs/data-model.md`, `docs/rbac.md`, `docs/reminders-spec.md`, `docs/api-conventions.md`, `docs/decisions.md`, `docs/open-questions.md`, `docs/PROJECT_BRIEF.md` (frozen original brief; `decisions.md` wins over it).

`git pull` first. Other people work on this project.

## Keep context current (mandatory)
Every change updates the docs it affects **in the same commit**:
- This repo's `PLAN.md`: tick status, add a Changelog line.
- `docs/STATUS.md`: update the repo row and add a Changelog line for anything another person should know.
- Route or schema change → run `pnpm openapi` and commit `openapi.json`. Breaking change → say so in the STATUS changelog.
- Table change → `docs/data-model.md` + `pnpm db:generate` (commit `drizzle/`).
- Permission/role change → `docs/rbac.md`. Reminder rule change → `docs/reminders-spec.md`.
- New decision → append to `docs/decisions.md`. Question answered → move it to Answered in `docs/open-questions.md`.
- A doc must never describe something the code no longer does.

## Rules
- **Do not invent business rules.** Not in the docs → add to `docs/open-questions.md` and ask Sarthak.
- **Do not widen scope.** Out of scope list: `docs/PROJECT_BRIEF.md` §2. New asks are change requests.
- Keep it simple: one API, one DB, no extra services, no speculative abstractions.
- **Public repo:** no secrets, no real patient data, no personal contact details, no commercial terms. Fake seed data only.
- Hard deadline 31 Dec 2026.

## Conventions
- Every route: zod schemas for input and each response code, `tags`, and `preHandler: requirePermission(...)` (except login/health).
- Every operational query filters by `branchScope(req.user)`. Another branch's record by id → 404.
- Audit-log create, update, delete, approve, and sensitive reads.
- Business dates are `date` in Asia/Kolkata; money is integer rupees.
- Never log request bodies or PII.
- Commit messages: Conventional Commits, small and focused.

## Layout
```
src/app.ts              Fastify setup, swagger, error format
src/env.ts              env parsing (zod)
src/auth/permissions.ts permission list + default roles
src/auth/session.ts     login/logout/me, session hook, requirePermission, branchScope
src/db/schema.ts        Drizzle tables
src/lib.ts              route helpers: branch scoping, pagination, phone, audit, errors
src/tasks.ts            reminder engine + daily pass
src/routes/             admin, leads, customers, tasks, money (payments+commission), refunds, returns (return, tracker, report CSV), documents (upload), dashboard
scripts/                seed, seed-reminders, reseed-users (dev), smoke (end-to-end check), openapi export
drizzle/                generated SQL migrations
deploy/                 nginx sample
docs/                   system-wide docs (see above)
```

## Commands
`pnpm dev` · `pnpm typecheck` · `pnpm db:generate` · `pnpm db:migrate` · `pnpm db:seed` · `pnpm openapi` · `pnpm build` · `pnpm start`
