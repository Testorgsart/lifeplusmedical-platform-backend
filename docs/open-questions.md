# Open questions

When one is answered: record the answer in the matching spec/PLAN, add a [decisions.md](decisions.md) entry if it is architectural, then move the row to **Answered** with the date.

Owner: **S** = Sarthak, **P** = POC (Mohammed Zaid / Life Plus).

| # | Question | Owner | Blocks | Needed by |
|---|---|---|---|---|
| 2 | Final **lead status list**, and the fields required per lead type. Proposal: `new, contacted, follow_up, quoted, scheduled, converted, not_interested, lost` | P | Operations | 2 Dec |
| 3 | **Roles** list (names, who does what) and user count per branch | P | RBAC seed, admin | 5 Dec |
| 4a | Rental end alert: last 6 days = end−6 … end−1, or include the end date? | P | Reminders | 2 Dec |
| 4b | Rental reports "day 1, 2, 3 and every 15th day": is day 1 the install day or the day after? Is "every 15th" days 15, 30, 45 from start? | P | Reminders | 2 Dec |
| 4c | Sleep study second call: due day +2, overdue from +3. OK? | P | Reminders | 2 Dec |
| 4d | Free service at 6, 12, 18, 24 months from **sale date** or from **delivery date**? | P | Service | 5 Dec |
| 5 | Report PDFs on WhatsApp: staff attach the file manually, or the message carries a secure expiring download link? | P/S | Operations, files | 2 Dec |
| 6 | Doctor commission: one fixed amount for everyone, or per doctor? How is payout tracked (cash/UPI/reference)? | P | Operations | 2 Dec |
| 7 | Sales: do report reminders (day 1, 2, 3, every 15th) apply? If yes, until when? | P | Reminders | 2 Dec |
| 8 | Client domain and subdomain names; who buys and provisions the server (and which provider/region) | P/S | Deploy | 15 Dec |
| 9 | WhatsApp message wording for: follow-up, report sent, rental end, service due, payment receipt, refund update | P | Templates | 5 Dec |
| 10 | Videos sent to new customers with doubts: should the platform store or link them? | P | Scope | 5 Dec |
| 11 | Upload size limit (propose 10 MB) and how long files are kept | P/S | Files | 5 Dec |
| 12 | Paid service price for devices other than CPAP/BiPAP | P | Service | 5 Dec |
| 13 | Finance/HR "basic involvement": confirm out of scope | P | Scope | 5 Dec |
| 15 | Managed Postgres provider for production (Neon / Supabase / RDS) and file storage provider; who owns the accounts and billing | S/P | Deploy | 15 Dec |
| 16 | Who on the client side builds which interface repo? | P | Planning | 2 Dec |
| 17 | Enquiry form: can staff add a new doctor on the spot when the source is a doctor not yet in the list, or must marketing/admin add doctors first? | P | Enquiry | 2 Dec |
| 18 | Duplicate enquiries: when a phone number already has an open lead, warn and link, or create a new lead anyway? | P | Enquiry | 2 Dec |
| 19 | Rental extension: just move the end date, or record each extension as its own period (with its own rent)? | P | Operations | 2 Dec |
| 21 | Refunds on **sales**: what is the refundable amount? Built as the sale's machine price; rentals use the deposit | P | Refunds | 15 Dec |
| 22 | Should the person who requests a refund be barred from approving it? Not enforced today | P | Refunds | 15 Dec |
| 20 | Which rentals count as "long-term" for the convince-to-buy call? | P | Reminders backlog | 5 Dec |

## Raised on 13 Dec 2026 (operations brief); simplest reading implemented

- **Q23 Who marks a refund "processed"?** Implemented: the return form can only pick *Processed* for users holding `refunds:approve`; others raise it as *Pending* and an approver pays it later (existing chain).
- **Q24 Who may download the return report (it holds bank details)?** Implemented: new permission `returns:report`, given to Head/CXO, Branch head and Operations executive. Each download is audit-logged.
- **Q25 Payment follow-up vs expiry task.** Implemented as one series (3/2/1 days before tenure end). Say if a separate mid-tenure payment reminder is wanted.
- **Q26 Are documents mandatory to convert?** Implemented: no. Conversion saves first; missing forms are flagged in the tables and can be uploaded later.
- **Q27 A rejected refund after a return** leaves the rental showing "refund not applicable" and there is no way to raise a new one yet.

## Answered

| # | Question | Answer | Date |
|---|---|---|---|
| 1 | Stack | TS/Fastify/Postgres + React/Vite (D3) | 28 Nov 2026 |
| 14 | GitHub org | `Testorgsart`, public repos (D9) | 28 Nov 2026 |
