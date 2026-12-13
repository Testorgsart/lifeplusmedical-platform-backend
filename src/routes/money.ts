import { and, count, desc, eq, gte, ilike, lte, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission } from '../auth/session.js';
import { db, schema } from '../db/index.js';
import { andAll, audit, BranchEnum, DateStr, ErrorBody, HttpError, Id, inBranch, listOf, notFound, offsetOf, Page, todayIST } from '../lib.js';

const { payments, patients, rentals, sales, sleepStudies, doctorCommissions, doctors, users } = schema;
export const PAYMENT_KINDS = ['rent', 'deposit', 'accessories', 'sleep_study', 'sale', 'service'] as const;
export const PAYMENT_MODES = ['cash', 'upi', 'transfer', 'challan', 'cheque', 'other'] as const;
const SUBJECT_TABLES = { rental: rentals, sale: sales, sleep_study: sleepStudies } as const;
const KIND_SUBJECT: Record<string, keyof typeof SUBJECT_TABLES> = { rent: 'rental', deposit: 'rental', accessories: 'rental', sale: 'sale', sleep_study: 'sleep_study' };

const PaymentOut = z.object({
  id: z.uuid(), receiptNo: z.string(), kind: z.enum(PAYMENT_KINDS), amount: z.number(), mode: z.enum(PAYMENT_MODES), utr: z.string().nullable(), challanRef: z.string().nullable(),
  receivedOn: z.string(), period: z.string().nullable(), subjectType: z.string(), subjectId: z.uuid(), patientId: z.uuid(), patientName: z.string(), patientPhone: z.string(),
  branch: BranchEnum, receivedByName: z.string().nullable(), createdAt: z.string(),
});
const paySel = () => db.select({ p: payments, patientName: patients.name, patientPhone: patients.phone, byName: users.name }).from(payments)
  .innerJoin(patients, eq(patients.id, payments.patientId)).leftJoin(users, eq(users.id, payments.receivedBy));
const toPayment = ({ p, patientName, patientPhone, byName }: Awaited<ReturnType<typeof paySel>>[number]) => ({
  id: p.id, receiptNo: p.receiptNo, kind: p.kind as (typeof PAYMENT_KINDS)[number], amount: p.amount, mode: p.mode as (typeof PAYMENT_MODES)[number], utr: p.utr, challanRef: p.challanRef,
  receivedOn: p.receivedOn, period: p.period, subjectType: p.subjectType, subjectId: p.subjectId, patientId: p.patientId, patientName, patientPhone, branch: p.branch,
  receivedByName: byName, createdAt: p.createdAt.toISOString(),
});

export default function moneyRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  r.get('/api/payments', {
    preHandler: requirePermission('payments:read'),
    schema: {
      tags: ['payments'],
      querystring: Page.extend({ subjectType: z.string().optional(), subjectId: z.uuid().optional(), patientId: z.uuid().optional(), kind: z.enum(PAYMENT_KINDS).optional(), from: DateStr.optional(), to: DateStr.optional(), q: z.string().optional() }),
      response: { 200: listOf(PaymentOut) },
    },
  }, async (req) => {
    const q = req.query; const term = q.q?.trim();
    const where = andAll(inBranch(payments.branch, req.user!), q.subjectType ? eq(payments.subjectType, q.subjectType) : undefined, q.subjectId ? eq(payments.subjectId, q.subjectId) : undefined,
      q.patientId ? eq(payments.patientId, q.patientId) : undefined, q.kind ? eq(payments.kind, q.kind) : undefined, q.from ? gte(payments.receivedOn, q.from) : undefined, q.to ? lte(payments.receivedOn, q.to) : undefined,
      term ? or(ilike(patients.name, `%${term}%`), ilike(patients.phone, `%${term}%`), ilike(payments.receiptNo, `%${term}%`)) : undefined);
    const rows = await paySel().where(where).orderBy(desc(payments.receivedOn), desc(payments.createdAt)).limit(q.pageSize).offset(offsetOf(q));
    const [{ n }] = await db.select({ n: count() }).from(payments).innerJoin(patients, eq(patients.id, payments.patientId)).where(where);
    return { total: n, items: rows.map(toPayment) };
  });

  r.get('/api/payments/:id', { preHandler: requirePermission('payments:read'), schema: { tags: ['payments'], params: Id, response: { 200: PaymentOut, 404: ErrorBody } } }, async (req) => {
    const [row] = await paySel().where(andAll(eq(payments.id, req.params.id), inBranch(payments.branch, req.user!)));
    if (!row) throw notFound();
    return toPayment(row);
  });

  r.post('/api/payments', {
    preHandler: requirePermission('payments:write'),
    schema: {
      tags: ['payments'],
      body: z.object({
        kind: z.enum(['rent', 'deposit', 'accessories', 'sleep_study', 'sale']), amount: z.number().int().positive(), mode: z.enum(PAYMENT_MODES),
        utr: z.string().trim().min(6).max(40).optional(), challanRef: z.string().trim().max(60).optional(),
        receivedOn: DateStr.optional(), period: DateStr.optional(), subjectId: z.uuid(),
      }),
      response: { 201: PaymentOut, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody },
    },
  }, async (req, reply) => {
    const b = req.body;
    if ((b.mode === 'upi' || b.mode === 'transfer') && !b.utr) throw new HttpError(400, 'utr_required', 'UTR / reference is required for UPI and bank transfer');
    if (b.kind === 'rent' && !b.period) throw new HttpError(400, 'period_required', 'Choose the period this rent is for (its first day)');
    const subjectType = KIND_SUBJECT[b.kind];
    const table = SUBJECT_TABLES[subjectType];
    const [subject] = await db.select().from(table).where(andAll(eq(table.id, b.subjectId), inBranch(table.branch, req.user!)));
    if (!subject) throw notFound();
    const period = b.period ?? null; // first day of the tenure paid for (15 days or 1 month), see customers.ts nextDue
    if (b.kind === 'rent') {
      const [dup] = await db.select({ id: payments.id }).from(payments).where(and(eq(payments.subjectId, b.subjectId), eq(payments.kind, 'rent'), eq(payments.period, period!)));
      if (dup) throw new HttpError(409, 'rent_already_paid', 'Rent for this period is already recorded');
    }
    const id = await db.transaction(async (tx) => {
      const [{ n }] = await tx.execute<{ n: string }>(sql`select nextval('receipt_seq')::text as n`);
      const receiptNo = `LP-${todayIST().slice(2, 4)}${todayIST().slice(5, 7)}-${n.padStart(5, '0')}`;
      const [p] = await tx.insert(payments).values({
        receiptNo, kind: b.kind, amount: b.amount, mode: b.mode, utr: b.utr, challanRef: b.challanRef, receivedOn: b.receivedOn ?? todayIST(), receivedBy: req.user!.id,
        period, subjectType, subjectId: b.subjectId, patientId: subject.patientId, branch: subject.branch,
      }).returning({ id: payments.id });
      // First rent payment on a doctor-referred rental creates its one-and-only commission row (amount is set when paid, Q6).
      if (b.kind === 'rent' && subjectType === 'rental' && 'doctorId' in subject && subject.doctorId) {
        await tx.insert(doctorCommissions).values({ doctorId: subject.doctorId, rentalId: subject.id, branch: subject.branch }).onConflictDoNothing();
      }
      return p.id;
    });
    await audit(req.user!.id, 'create', 'payment', id, { kind: b.kind, amount: b.amount, mode: b.mode, subjectId: b.subjectId });
    return reply.code(201).send(toPayment((await paySel().where(eq(payments.id, id)))[0]));
  });

  // ---- doctor commissions ----
  const CommissionOut = z.object({
    id: z.uuid(), doctorId: z.uuid(), doctorName: z.string(), rentalId: z.uuid(), patientName: z.string(), amount: z.number().nullable(), status: z.enum(['due', 'paid']),
    payoutMode: z.string().nullable(), payoutRef: z.string().nullable(), paidOn: z.string().nullable(), branch: BranchEnum, createdAt: z.string(),
  });
  const comSel = () => db.select({ c: doctorCommissions, doctorName: doctors.name, patientName: patients.name }).from(doctorCommissions)
    .innerJoin(doctors, eq(doctors.id, doctorCommissions.doctorId)).innerJoin(rentals, eq(rentals.id, doctorCommissions.rentalId)).innerJoin(patients, eq(patients.id, rentals.patientId));
  const toCom = ({ c, doctorName, patientName }: Awaited<ReturnType<typeof comSel>>[number]) => ({
    id: c.id, doctorId: c.doctorId, doctorName, rentalId: c.rentalId, patientName, amount: c.amount, status: c.status as 'due' | 'paid',
    payoutMode: c.payoutMode, payoutRef: c.payoutRef, paidOn: c.paidOn, branch: c.branch, createdAt: c.createdAt.toISOString(),
  });

  r.get('/api/commissions', {
    preHandler: requirePermission('commission:read'),
    schema: { tags: ['commission'], querystring: Page.extend({ status: z.enum(['due', 'paid']).optional(), doctorId: z.uuid().optional() }), response: { 200: listOf(CommissionOut) } },
  }, async (req) => {
    const where = andAll(inBranch(doctorCommissions.branch, req.user!), req.query.status ? eq(doctorCommissions.status, req.query.status) : undefined, req.query.doctorId ? eq(doctorCommissions.doctorId, req.query.doctorId) : undefined);
    const rows = await comSel().where(where).orderBy(desc(doctorCommissions.createdAt)).limit(req.query.pageSize).offset(offsetOf(req.query));
    const [{ n }] = await db.select({ n: count() }).from(doctorCommissions).where(where);
    return { total: n, items: rows.map(toCom) };
  });

  r.post('/api/commissions/:id/pay', {
    preHandler: requirePermission('commission:pay'),
    schema: {
      tags: ['commission'], params: Id,
      body: z.object({ amount: z.number().int().positive(), mode: z.enum(PAYMENT_MODES), reference: z.string().trim().max(60).optional(), paidOn: DateStr.optional() }),
      response: { 200: CommissionOut, 404: ErrorBody, 409: ErrorBody },
    },
  }, async (req) => {
    const [cur] = await comSel().where(andAll(eq(doctorCommissions.id, req.params.id), inBranch(doctorCommissions.branch, req.user!)));
    if (!cur) throw notFound();
    if (cur.c.status === 'paid') throw new HttpError(409, 'already_paid', 'This commission is already paid');
    if ((req.body.mode === 'upi' || req.body.mode === 'transfer') && !req.body.reference) throw new HttpError(400, 'reference_required', 'Reference is required for UPI and bank transfer');
    await db.update(doctorCommissions).set({ status: 'paid', amount: req.body.amount, payoutMode: req.body.mode, payoutRef: req.body.reference, paidOn: req.body.paidOn ?? todayIST(), paidBy: req.user!.id }).where(eq(doctorCommissions.id, cur.c.id));
    await audit(req.user!.id, 'update', 'doctor_commission', cur.c.id, { paid: req.body });
    return toCom((await comSel().where(eq(doctorCommissions.id, cur.c.id)))[0]);
  });
}
