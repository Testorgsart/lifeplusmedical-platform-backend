# Architecture

Status: **v1, 28 Nov 2026.** Owner: Sarthak. Decisions behind this: [decisions.md](decisions.md).

## Shape

One API, one Postgres database, five small web interfaces. Each interface is its own repo and its own subdomain.

```
                       ┌────────────────────── one Linux server (India) ──────────────────────┐
 browser ── HTTPS ──▶  │ nginx                                                                 │
 enquiry.<domain>      │   /        → static build of the matching interface repo              │
 ops.<domain>          │   /api/*   → 127.0.0.1:3000  (Fastify API, run by pm2)  ──────────────┼──▶ Postgres (managed: Neon / Supabase / RDS)
 marketing.<domain>    │                                                                       │
 service.<domain>      │                                          └── S3-compatible storage ───┼──▶ private bucket (uploads)
 admin.<domain>        └───────────────────────────────────────────────────────────────────────┘
```

| Repo | Subdomain (placeholder) | Who uses it | Dev port |
|---|---|---|---|
| `lifeplusmedical-platform-backend` | `/api` on every subdomain | — | 3000 |
| `lifeplusmedical-enquiry-client` | `enquiry.` | Staff taking enquiry calls | 5173 |
| `lifeplusmedical-operations-client` | `ops.` | Ops team, branch heads, refund pickup staff and approvers | 5174 |
| `lifeplusmedical-marketing-client` | `marketing.` | Marketing agents, branch heads | 5175 |
| `lifeplusmedical-service-client` | `service.` | Service technicians | 5176 |
| `lifeplusmedical-admin-interface` | `admin.` | Heads/CXO: all-data CRUD, users and roles, dashboard | 5177 |

Final subdomain names and the client domain: [open-questions.md](open-questions.md).

## Stack

| Layer | Choice |
|---|---|
| API | Node + TypeScript, Fastify 5, zod schemas (validation + OpenAPI), Drizzle ORM, `postgres` driver |
| DB | PostgreSQL. Any provider: only `DATABASE_URL` changes |
| Interfaces | React + Vite + TypeScript, Tailwind CSS, react-router, `openapi-fetch` typed client |
| Process | pm2, single instance (the reminder scheduler runs in-process) |
| Proxy/TLS | nginx + Let's Encrypt (certbot). Sample: [`deploy/nginx.conf.example`](../deploy/nginx.conf.example) |
| Files | S3-compatible bucket (Supabase Storage, Cloudflare R2, AWS S3; India region where possible) |

## Same-origin by design

Every subdomain serves its interface at `/` and proxies `/api/` to the API. In dev, Vite proxies `/api` to `localhost:3000` the same way. So:
- no CORS anywhere;
- interfaces call relative URLs (`/api/leads`), the same code works in dev and prod.

## Auth (one login for all interfaces)

- Username + password, argon2id hashes. No OTP/SMS.
- `POST /api/auth/login` creates a session row (DB stores only the sha256 of the token) and sets cookie `lp_session`: `HttpOnly`, `Secure` (prod), `SameSite=Lax`, `Domain=<COOKIE_DOMAIN>` = parent domain. Logging in on one subdomain logs you in on all.
- Session lifetime 7 days. Deactivating a user blocks them on their next request.
- 5 wrong passwords → account locked 15 minutes.
- **CSRF:** `SameSite=Lax` plus an Origin check: any POST/PATCH/PUT/DELETE whose `Origin` is not in `ALLOWED_ORIGINS` is rejected.
- `GET /api/auth/me` returns the user, branch, permission list, and the interfaces they may open. Interfaces use it to show/hide UI. **The API re-checks everything on every request.**

## Authorisation

Details: [rbac.md](rbac.md). In short, every handler:
1. `preHandler: requirePermission('leads.view')`: 401 or 403 otherwise.
2. Filters by `branchScope(req.user)`: a branch user only ever reads or writes their own branch's rows; `null` means All.
3. Writes an `audit_log` row for create, update, delete, approve, and sensitive reads (bank details).

## The API contract

- Every route declares zod schemas for params, query, body and each response code, plus a `tags` entry. These generate `openapi.json`.
- `pnpm openapi` in the backend writes `openapi.json` at the repo root. **Commit it with the route change.**
- Interface repos run `pnpm gen:api`, which reads `../lifeplusmedical-platform-backend/openapi.json` and writes `src/api/schema.d.ts`. Calls are then typed end to end: `api.GET('/api/leads', { params: { query: { status: 'follow_up' } } })`.
- Live docs (dev): http://localhost:3000/api/docs
- Conventions (errors, lists, dates, money): [api-conventions.md](api-conventions.md).

## Reminders and tasks

Rules are rows; a generator turns (rule, subject) into dated `tasks`, idempotent via `unique(rule_id, subject_type, subject_id, due_on)`. Generation runs when a subject's anchor date changes and in a daily safety-net pass (06:00 IST) inside the API process. Full spec: [reminders-spec.md](reminders-spec.md).

## Files

- Upload: `POST /api/documents` (multipart) → the API checks size (10 MB, OPEN) and real file type (PDF, JPEG, PNG by magic bytes) → stores in a private bucket under a random key → `documents` row with tags (patient, lead, branch, entity, uploader, doc_type).
- Download: `GET /api/documents/:id/url` → permission + branch check → short-lived signed URL (5 min).
- Report links in WhatsApp messages (if chosen, OPEN): separate expiring public token endpoint.

## WhatsApp message preparation

`POST /api/messages/prepare { template, subject }` → fills the template from the subject's data, normalises the phone (`+91`, digits only), returns `{ text, url: "https://wa.me/91XXXXXXXXXX?text=..." }` and logs a `message_prepared` event. Staff tap the link and send from their own WhatsApp. No automatic sending.

## Sensitive data

- Bank details: AES-256-GCM at application level; key in env (`BANK_DETAILS_KEY`), never in the DB. Lists show masked account numbers; full details only with `refunds.bank_details.view`, and every view is audit-logged.
- No PII in logs (Fastify logs method/URL/status only; never log bodies).

## Environments

| | API | DB | Interfaces |
|---|---|---|---|
| Local | `pnpm dev` (port 3000) | Local Postgres, Docker, or a Neon dev branch | `pnpm dev` per repo (ports above) |
| Production | pm2 on the server | Managed Postgres (provider OPEN) | Static builds in `/var/www/<repo>` |

## Deploy (production)

Backend:
```
git pull && pnpm install --frozen-lockfile && pnpm build && pnpm db:migrate && pm2 reload lifeplus-api
```
Each interface:
```
git pull && pnpm install --frozen-lockfile && pnpm build && rsync -a --delete dist/ /var/www/<repo>/
```

## Backups

Managed Postgres point-in-time recovery, plus a daily `pg_dump` to the storage bucket (7 daily, 4 weekly). Restore is tested once before go-live. Bucket versioning on for uploads. Owner and provider: OPEN.

## Observability

pm2 logs with rotation (`pm2 install pm2-logrotate`), `GET /api/health` for an uptime monitor. Add error tracking only if needed.

## Local setup (all repos)

Clone all six repos **side by side** in one folder (interfaces read `../lifeplusmedical-platform-backend/openapi.json`):
```
lifeplus/
  lifeplusmedical-platform-backend/
  lifeplusmedical-enquiry-client/
  lifeplusmedical-operations-client/
  ...
```
