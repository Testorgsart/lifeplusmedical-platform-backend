// Operations dashboard: the counts. The task lists come from GET /api/tasks (same data, same scoping).
import { and, count, eq, inArray, lte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission } from '../auth/session.js';
import { db, schema } from '../db/index.js';
import { andAll, inBranch, todayIST } from '../lib.js';
import { nextDue } from '../rentalSql.js';
import { addDays } from '../tasks.js';

const { rentals, sales, sleepStudies, refunds, tasks, leads } = schema;

export default function dashboardRoutes(app: FastifyInstance) {
  app.withTypeProvider<ZodTypeProvider>().get('/api/dashboard/operations', {
    preHandler: requirePermission('tasks:read'),
    schema: { tags: ['dashboard'], response: { 200: z.object({ activeRentals: z.number(), rentalsEndingSoon: z.number(), rentalPaymentsDue: z.number(), activeSleepStudies: z.number(), completedSales: z.number(), servicesDueSoon: z.number(), pendingRefunds: z.number(), pendingFollowUps: z.number(), openLeads: z.number() }) } },
  }, async (req) => {
    const u = req.user!; const today = todayIST();
    const n = async (q: Promise<{ n: number }[]>) => (await q)[0].n;
    const active = (extra?: ReturnType<typeof sql>) => andAll(eq(rentals.status, 'active'), inBranch(rentals.branch, u), extra);
    const [activeRentals, rentalsEndingSoon, rentalPaymentsDue, activeSleepStudies, completedSales, servicesDueSoon, pendingRefunds, pendingFollowUps, openLeads] = await Promise.all([
      n(db.select({ n: count() }).from(rentals).where(active())),
      n(db.select({ n: count() }).from(rentals).where(andAll(active(), lte(rentals.endDate, addDays(today, 7))))),
      n(db.select({ n: count() }).from(rentals).where(active(sql`${nextDue} <= ${today}`))),
      n(db.select({ n: count() }).from(sleepStudies).where(andAll(sql`${sleepStudies.doneOn} is null`, inBranch(sleepStudies.branch, u)))),
      n(db.select({ n: count() }).from(sales).where(inBranch(sales.branch, u))),
      n(db.select({ n: count() }).from(sales).where(andAll(lte(sales.nextServiceOn, addDays(today, 30)), inBranch(sales.branch, u)))),
      n(db.select({ n: count() }).from(refunds).where(andAll(inArray(refunds.status, ['pending', 'approved']), inBranch(refunds.branch, u)))),
      n(db.select({ n: count() }).from(tasks).where(andAll(inArray(tasks.status, ['open', 'snoozed']), sql`coalesce(${tasks.snoozedUntil}, ${tasks.dueOn}) <= ${today}`, inBranch(tasks.branch, u)))),
      n(db.select({ n: count() }).from(leads).where(andAll(inArray(leads.status, ['new', 'contacted', 'follow_up', 'quoted', 'scheduled']), sql`${leads.deletedAt} is null`, inBranch(leads.branch, u)))),
    ]);
    return { activeRentals, rentalsEndingSoon, rentalPaymentsDue, activeSleepStudies, completedSales, servicesDueSoon, pendingRefunds, pendingFollowUps, openLeads };
  });
}
