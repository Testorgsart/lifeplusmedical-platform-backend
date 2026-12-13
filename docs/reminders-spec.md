# Reminders and tasks

Status: **Spec v1, 28 Nov 2026. Built 12 Dec 2026** (`src/tasks.ts`, `scripts/seed-reminders.ts`; `SALE_SERVICE_DUE` is seeded inactive until the equipment register exists). Rules marked ASSUMPTION wait on answers in [open-questions.md](open-questions.md) (Q4). The rules are data, so a changed answer means editing a row, not code.

## What staff see

**My Tasks** (Operations interface, also Service):
- Sections: **Overdue**, **Today**, **Upcoming (7 days)**.
- A task shows: title, patient/lead name, phone, due date, a link to the record, and a **Prepare WhatsApp** button when the rule has a template.
- Actions: **Done** (with an optional note), **Snooze** (pick a date), **Cancel** (needs a reason).
- Who sees a task: the assignee, plus anyone with `tasks.view` in that branch (so nothing is lost when someone is on leave).

Alerts appear inside the system only. Patients are contacted only through click-to-chat messages that staff send themselves.

## Rules (seeded)

Day offsets count calendar days from the anchor date (Asia/Kolkata). `+1` = the next day.

| Code | Subject | Anchor | Schedule | Only while | Assignee | Template | Source |
|---|---|---|---|---|---|---|---|
| `LEAD_FOLLOW_UP` | lead | next_follow_up_on | day 0 | status is open (not converted/not_interested/lost) | lead owner, else branch head | `follow_up` | Confirmed |
| `RENTAL_END_CHECK` | rental | end_date | days −3, −2, −1 | status = active | lead owner | `rental_end_reminder` | Changed 13 Dec (operations brief: 3 days, was 6). Doubles as the payment follow-up. Done with outcome *payment received* or *extended* extends the rental by one tenure |
| `RENTAL_REPORT` | rental | start_date | days +1, +2, +3, then every 15 days from +15, up to end_date | status = active | lead owner | `report_sent` | Confirmed. ASSUMPTION: day N = start + N |
| `SLEEP_STUDY_CALL_1` | sleep_study | done_on | +1 | — | lead owner | `follow_up` | Confirmed ("next morning") |
| `SLEEP_STUDY_CALL_2` | sleep_study | done_on | +2 (overdue from +3) | — | lead owner | `follow_up` | Confirmed. ASSUMPTION on +2/+3 |
| `SALE_SERVICE_DUE` | sale | next_service_on | day 0 | none | lead owner | `service_due` | Changed 13 Dec: ACTIVE. `next_service_on` = sold_on + 6 months, then each completed service + 6 months. Completing the task (or `POST /api/sales/:id/service-done`) closes it and moves the date |

Technical service leads use `LEAD_FOLLOW_UP` only in this phase.

### Backlog rules (seeded with `active = false`; switch on in admin once the POC confirms)

| Code | Subject | Anchor | Schedule | Note |
|---|---|---|---|---|
| `RENTAL_CALL_1` | rental | start_date | +1 | "Call next morning" (working notes) |
| `SALE_CALL_1` | sale | sold_on | +1 | Same |
| `SALE_REPORT` | sale | sold_on | +1, +2, +3, then every 15 days | Needs an end point (OPEN Q7) |
| `SLEEP_STUDY_RECEIPT` | sleep_study | done_on | +1 | "Receipt sent next morning" |
| `RENT_DUE` | rental | start_date | monthly on the same day while active | Payment reminder; rent is collected at the start of each month |

## Worked examples

**Rental**: start Tue 1 Dec 2026, end Thu 31 Dec 2026.
- `RENTAL_REPORT`: 2 Dec, 3 Dec, 4 Dec, 16 Dec, 31 Dec.
- `RENTAL_END_CHECK`: 25, 26, 27, 28, 29, 30 Dec.
- **Extended** on 27 Dec to end 31 Jan 2027: any still-open end-checks for 27 to 30 Dec are cancelled (25 and 26 Dec stay as they are, done or overdue). New end-checks are created for 25 to 30 Jan. Reports continue on 15 Jan (day 45) and 30 Jan (day 60).
- **Ended early** on 20 Dec (status → ended): every open future task for this rental is cancelled.

**Sleep study** done Thu 3 Dec 2026: call 1 due Fri 4 Dec; call 2 due Sat 5 Dec, shown as overdue from Sun 6 Dec.

**Sale** on 10 Dec 2026, Life Plus equipment: service due 10 Jun 2027, 10 Dec 2027, 10 Jun 2028, 10 Dec 2028. Month ends clamp: a sale on 31 Aug gets 28/29 Feb.

**Lead** with follow-up set to 30 Nov → task due 30 Nov. Moved to 2 Dec → the open 30 Nov task is cancelled and a 2 Dec task is created. Status set to `not_interested` → the open task is cancelled.

## Rule row format

```jsonc
{
  "code": "RENTAL_REPORT",
  "subject_type": "rental",          // lead | rental | sale | sleep_study | equipment
  "anchor": "start_date",            // a date column on the subject
  "schedule": { "days": [1, 2, 3], "every": 15, "from": 15, "until": "end_date" },
  "condition": { "status": ["active"] },
  "assignee": "lead_owner",          // lead_owner | role:Branch head | role:Service technician
  "template_code": "report_sent",
  "title": "Send report (day {day}) to {patient_name}",
  "active": true
}
```

Supported schedule keys: `days` (list of offsets, may be negative), `months` (list), `every` + `from` + `until` (repeat every N days from offset `from` while ≤ the `until` date column). A new rule is just a new row if it uses an existing subject, anchor and schedule shape. A new subject type or anchor is a small code change.

## Engine

```
regenerate(subject_type, subject_id):            -- runs in the same transaction as the subject's create/update
  for rule in active rules for subject_type:
    s = load subject
    if anchor is null or condition fails:
      cancel open tasks (rule, s) with due_on ≥ today
      continue
    dates = expand(rule.schedule, s[rule.anchor], s)
    insert tasks for d in dates where d ≥ today      -- ON CONFLICT (rule_id, subject_type, subject_id, due_on) DO NOTHING
    cancel open tasks (rule, s) with due_on ≥ today and due_on ∉ dates
```

- **Daily pass** at 06:00 IST, inside the API process: runs `regenerate` for every subject an active rule applies to. This is a safety net and picks up rules switched on later. It is idempotent, so running it twice is harmless.
- Past dates are never back-filled: a rental entered late does not produce a pile of overdue tasks.
- **Overdue** is computed (`status = open and due_on < today`), not stored.
- Completing a task on a lead appends a `lead_events` row.
- Single pm2 instance, so no locking is needed. If the API is ever scaled out, move the daily pass to one process.

## API (planned)

| Method | Path | Permission |
|---|---|---|
| GET | `/api/tasks?bucket=overdue\|today\|upcoming&branch=` | tasks.view |
| POST | `/api/tasks/:id/done` `{ note? }` | tasks.view |
| POST | `/api/tasks/:id/snooze` `{ until }` | tasks.view |
| POST | `/api/tasks/:id/cancel` `{ reason }` | tasks.view |
| GET/PATCH | `/api/admin/reminder-rules` | admin.data |
| GET/PATCH | `/api/admin/message-templates` | admin.data |
