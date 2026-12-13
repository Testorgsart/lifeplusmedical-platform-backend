// Rent payment cover. A rent payment's `period` is the first day of the tenure it pays for, so the next payment
// is due one tenure after the latest period (or on the start date if nothing is paid yet).
import { sql } from 'drizzle-orm';
import { schema } from './db/index.js';

const { rentals } = schema;
export const lastRent = sql<string | null>`(select max(period) from payments where payments.subject_id = ${rentals.id} and payments.kind = 'rent')`;
export const nextDue = sql<string>`coalesce(case when ${rentals.tenure} = '15_days' then (${lastRent} + 15) else (${lastRent} + interval '1 month')::date end, ${rentals.startDate})`;
