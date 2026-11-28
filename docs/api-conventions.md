# API conventions

Rules every endpoint follows. Interface builders can rely on them, and backend changes must keep them.

## Basics

- All routes live under `/api`, JSON in and out. Uploads use `multipart/form-data`.
- The interfaces call relative paths (`/api/...`). The session cookie travels automatically: no tokens, nothing in localStorage.
- Always use the generated typed client (`src/api/client.ts`). Don't hand-write `fetch` calls or redeclare response types.

## Responses and errors

| Code | Meaning | Body |
|---|---|---|
| 200 / 201 | OK / created | the resource |
| 204 | OK, no body | — |
| 400 | Validation failed | `{ error: "validation", issues: [...] }` |
| 401 | Not logged in | `{ error: "unauthenticated" }`. Show the login screen |
| 403 | Logged in, lacks permission | `{ error: "forbidden", permission }` |
| 404 | Not found, **or another branch's record** | `{ error: "not_found" }` |
| 409 | Conflict (duplicate, invalid state change) | `{ error: "<code>", message }` |
| 423 | Account locked | `{ error: "locked" }` |

## Lists

`GET /api/<things>?q=&page=1&pageSize=50&sort=-created_at&<filters>` returns `{ items: [...], total }`. `pageSize` is capped at 200. Excel export endpoints (admin) stream `.xlsx`.

## Data formats

- IDs: UUID strings.
- Dates: `YYYY-MM-DD` (business dates like start_date, due_on). Timestamps: ISO 8601 UTC. Show them in Asia/Kolkata.
- Money: integer rupees.
- Phone: send what the user typed. The API normalises it to 10 digits or rejects it.
- Enums: lowercase snake_case strings, listed in `openapi.json`.
- Branch: `udupi | mangalore | shimoga`. A branch user never sends it: the server uses their branch. All-branch users must send it on create.

## Changing the API (backend)

1. Change the route and its zod schemas.
2. Run `pnpm openapi` and commit `openapi.json` in the same commit.
3. Breaking change (renamed/removed field, changed meaning): note it in `docs/STATUS.md` › Changelog and tell the interface owners. Prefer additive changes.
4. Interface repos then run `pnpm gen:api`. TypeScript errors show exactly what to update.
