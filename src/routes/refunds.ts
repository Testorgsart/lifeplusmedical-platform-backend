import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { and, count, desc, eq, ilike, lte, ne, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission, type SessionUser } from '../auth/session.js';
import { db, schema } from '../db/index.js';
import { env } from '../env.js';
import { addDays } from '../tasks.js';
import { andAll, audit, BranchEnum, DateStr, ErrorBody, HttpError, Id, inBranch, listOf, notFound, offsetOf, Page, todayIST } from '../lib.js';

const { refunds, patients, rentals, sales, users } = schema;
const Bank = z.object({ accountName: z.string().trim().min(1), accountNumber: z.string().trim().regex(/^\d{6,20}$/, 'Digits only'), ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Check the IFSC'), bankName: z.string().trim().min(1) });
const Deduction = z.object({ type: z.enum(['transport', 'damage', 'other']), amount: z.number().int().positive(), note: z.string().max(200).optional() });

function key() {
  if (!env.BANK_DETAILS_KEY) throw new HttpError(503, 'encryption_not_configured', 'BANK_DETAILS_KEY is not set on the server');
  return Buffer.from(env.BANK_DETAILS_KEY, 'hex');
}
const encrypt = (data: unknown) => { // iv(12) | tag(16) | ciphertext
  const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(data), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
};
const decrypt = (buf: Buffer) => {
  const d = createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12)); d.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')) as z.infer<typeof Bank>;
};

const RefundOut = z.object({
  id: z.uuid(), subjectType: z.enum(['rental', 'sale']), subjectId: z.uuid(), patientId: z.uuid(), patientName: z.string(), patientPhone: z.string(), branch: BranchEnum,
  reason: z.string(), returnedOn: z.string(), collectedByName: z.string().nullable(), problems: z.string().nullable(), depositAmount: z.number(), deductions: z.array(Deduction), refundAmount: z.number(),
  bankAccountLast4: z.string(), status: z.enum(['pending', 'approved', 'paid', 'rejected']), approvedByName: z.string().nullable(), approvedAt: z.string().nullable(), rejectedReason: z.string().nullable(),
  neftUtr: z.string().nullable(), refundedOn: z.string().nullable(), challanRef: z.string().nullable(), createdAt: z.string(),
});

export default function refundRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['refunds'];
  const sel = () => db.select({ x: refunds, patientName: patients.name, patientPhone: patients.phone, collector: users.name }).from(refunds)
    .innerJoin(patients, eq(patients.id, refunds.patientId)).leftJoin(users, eq(users.id, refunds.collectedBy));
  const toRefund = async ({ x, patientName, patientPhone, collector }: Awaited<ReturnType<typeof sel>>[number]) => {
    const approver = x.approvedBy ? (await db.select({ n: users.name }).from(users).where(eq(users.id, x.approvedBy)))[0]?.n ?? null : null;
    return {
      id: x.id, subjectType: x.subjectType as 'rental' | 'sale', subjectId: x.subjectId, patientId: x.patientId, patientName, patientPhone, branch: x.branch, reason: x.reason, returnedOn: x.returnedOn,
      collectedByName: collector, problems: x.problems, depositAmount: x.depositAmount, deductions: x.deductions as z.infer<typeof Deduction>[], refundAmount: x.refundAmount, bankAccountLast4: x.bankAccountLast4,
      status: x.status as 'pending', approvedByName: approver, approvedAt: x.approvedAt?.toISOString() ?? null, rejectedReason: x.rejectedReason, neftUtr: x.neftUtr, refundedOn: x.refundedOn, challanRef: x.challanRef, createdAt: x.createdAt.toISOString(),
    };
  };
  const one = async (id: string, user: Parameters<typeof inBranch>[1]) => {
    const [row] = await sel().where(andAll(eq(refunds.id, id), inBranch(refunds.branch, user)));
    if (!row) throw notFound();
    return row;
  };

  // Rentals that ended or end within a week, and sales, that don't already have a live refund.
  r.get('/api/refunds/candidates', {
    preHandler: requirePermission('refunds:request'),
    schema: { tags, querystring: z.object({ q: z.string().optional() }),
      response: { 200: z.object({ items: z.array(z.object({ subjectType: z.enum(['rental', 'sale']), subjectId: z.uuid(), patientName: z.string(), patientPhone: z.string(), label: z.string(), depositAmount: z.number() })) }) } },
  }, async (req) => {
    const term = req.query.q?.trim();
    const find = term ? or(ilike(patients.name, `%${term}%`), ilike(patients.phone, `%${term.replace(/\D/g, '') || term}%`)) : undefined;
    const live = (await db.select({ id: refunds.subjectId }).from(refunds).where(and(inBranch(refunds.branch, req.user!), ne(refunds.status, 'rejected')))).map((x) => x.id);
    const rent = await db.select({ x: rentals, name: patients.name, phone: patients.phone }).from(rentals).innerJoin(patients, eq(patients.id, rentals.patientId))
      .where(andAll(inBranch(rentals.branch, req.user!), or(eq(rentals.status, 'ended'), lte(rentals.endDate, addDays(todayIST(), 7))), find)).orderBy(rentals.endDate).limit(50);
    const sold = await db.select({ x: sales, name: patients.name, phone: patients.phone }).from(sales).innerJoin(patients, eq(patients.id, sales.patientId))
      .where(andAll(inBranch(sales.branch, req.user!), find)).orderBy(desc(sales.soldOn)).limit(50);
    return { items: [
      ...rent.filter(({ x }) => !live.includes(x.id)).map(({ x, name, phone }) => ({ subjectType: 'rental' as const, subjectId: x.id, patientName: name, patientPhone: phone, label: `Rental ${x.startDate} to ${x.endDate}`, depositAmount: x.deposit })),
      ...sold.filter(({ x }) => !live.includes(x.id)).map(({ x, name, phone }) => ({ subjectType: 'sale' as const, subjectId: x.id, patientName: name, patientPhone: phone, label: `Sale on ${x.soldOn}`, depositAmount: x.machinePrice })),
    ] };
  });

  r.post('/api/refunds', {
    preHandler: requirePermission('refunds:request'),
    schema: {
      tags,
      body: z.object({ subjectType: z.enum(['rental', 'sale']), subjectId: z.uuid(), reason: z.string().trim().min(1).max(500), returnedOn: DateStr, problems: z.string().max(1000).optional(), deductions: z.array(Deduction).default([]), bank: Bank }),
      response: { 201: RefundOut, 400: ErrorBody, 404: ErrorBody, 409: ErrorBody, 503: ErrorBody },
    },
  }, async (req, reply) => {
    const b = req.body;
    const table = b.subjectType === 'rental' ? rentals : sales;
    const [s] = await db.select().from(table).where(andAll(eq(table.id, b.subjectId), inBranch(table.branch, req.user!)));
    if (!s) throw notFound();
    const [dup] = await db.select({ id: refunds.id }).from(refunds).where(and(eq(refunds.subjectId, b.subjectId), ne(refunds.status, 'rejected')));
    if (dup) throw new HttpError(409, 'refund_exists', 'A refund already exists for this record');
    const deposit = 'deposit' in s ? s.deposit : (s as typeof sales.$inferSelect).machinePrice;
    const refundAmount = deposit - b.deductions.reduce((a, d) => a + d.amount, 0); // computed server-side, never trusted from the client
    if (refundAmount < 0) throw new HttpError(400, 'deductions_exceed_deposit', 'Deductions are more than the deposit');
    const [row] = await db.insert(refunds).values({
      subjectType: b.subjectType, subjectId: b.subjectId, patientId: s.patientId, branch: s.branch, reason: b.reason, returnedOn: b.returnedOn, collectedBy: req.user!.id, problems: b.problems,
      depositAmount: deposit, deductions: b.deductions, refundAmount, bankDetailsEnc: encrypt(b.bank), bankAccountLast4: b.bank.accountNumber.slice(-4), createdBy: req.user!.id,
    }).returning({ id: refunds.id });
    await audit(req.user!.id, 'create', 'refund', row.id, { subjectType: b.subjectType, subjectId: b.subjectId, refundAmount }); // never the bank details
    return reply.code(201).send(await toRefund(await one(row.id, req.user!)));
  });

  r.get('/api/refunds', {
    preHandler: requirePermission('refunds:read'),
    schema: { tags, querystring: Page.extend({ status: z.enum(['pending', 'approved', 'paid', 'rejected']).optional(), q: z.string().optional() }), response: { 200: listOf(RefundOut) } },
  }, async (req) => {
    const term = req.query.q?.trim();
    const where = andAll(inBranch(refunds.branch, req.user!), req.query.status ? eq(refunds.status, req.query.status) : undefined, term ? or(ilike(patients.name, `%${term}%`), ilike(patients.phone, `%${term}%`)) : undefined);
    const rows = await sel().where(where).orderBy(desc(refunds.createdAt)).limit(req.query.pageSize).offset(offsetOf(req.query));
    const [{ n }] = await db.select({ n: count() }).from(refunds).innerJoin(patients, eq(patients.id, refunds.patientId)).where(where);
    return { total: n, items: await Promise.all(rows.map(toRefund)) };
  });
  r.get('/api/refunds/:id', { preHandler: requirePermission('refunds:read'), schema: { tags, params: Id, response: { 200: RefundOut, 404: ErrorBody } } }, async (req) => toRefund(await one(req.params.id, req.user!)));

  r.get('/api/refunds/:id/bank-details', {
    preHandler: requirePermission('refunds:approve'),
    schema: { tags, params: Id, response: { 200: Bank, 404: ErrorBody, 503: ErrorBody } },
  }, async (req) => {
    const { x } = await one(req.params.id, req.user!);
    const details = decrypt(x.bankDetailsEnc);
    await audit(req.user!.id, 'view_sensitive', 'refund_bank_details', x.id);
    return details;
  });

  const decide = async (id: string, user: SessionUser, from: string, set: Partial<typeof refunds.$inferInsert>, action: string) => {
    const { x } = await one(id, user);
    if (x.status !== from) throw new HttpError(409, 'bad_state', `Refund is ${x.status}, expected ${from}`);
    await db.update(refunds).set(set).where(and(eq(refunds.id, id), eq(refunds.status, from)));
    await audit(user.id, action, 'refund', id, { from: x.status, to: set.status });
    return toRefund(await one(id, user));
  };
  const post = (body: z.ZodType) => ({ preHandler: requirePermission('refunds:approve'), schema: { tags, params: Id, body, response: { 200: RefundOut, 404: ErrorBody, 409: ErrorBody } } });

  r.post('/api/refunds/:id/approve', post(z.object({}).default({})), async (req) =>
    decide(req.params.id, req.user!, 'pending', { status: 'approved', approvedBy: req.user!.id, approvedAt: new Date() }, 'approve'));
  r.post('/api/refunds/:id/reject', post(z.object({ reason: z.string().trim().min(1).max(500) })), async (req) =>
    decide(req.params.id, req.user!, 'pending', { status: 'rejected', approvedBy: req.user!.id, approvedAt: new Date(), rejectedReason: (req.body as { reason: string }).reason }, 'approve'));
  r.post('/api/refunds/:id/paid', post(z.object({ neftUtr: z.string().trim().min(6).max(40), refundedOn: DateStr, challanRef: z.string().trim().max(60).optional() })), async (req) => {
    const b = req.body as { neftUtr: string; refundedOn: string; challanRef?: string };
    return decide(req.params.id, req.user!, 'approved', { status: 'paid', neftUtr: b.neftUtr, refundedOn: b.refundedOn, challanRef: b.challanRef }, 'update');
  });
}
