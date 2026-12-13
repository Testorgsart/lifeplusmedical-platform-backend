// Rental machine return, returned-patient tracking and the daily return report.
// A return ends the rental (status 'returned'), keeps all original rental data, and raises one refund request
// in the existing refunds table (approval chain unchanged). "Not applicable" = returned with no refund row.
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission } from '../auth/session.js';
import { Bank, decrypt, encrypt } from '../crypto.js';
import { db, schema } from '../db/index.js';
import { andAll, audit, BranchEnum, DateStr, ErrorBody, HttpError, Id, inBranch, listOf, notFound, offsetOf, Page, todayIST } from '../lib.js';

const { rentals, patients, refunds, tasks, doctors } = schema;
const CONDITIONS = ['good', 'damaged', 'needs_servicing'] as const;
const REFUND_STATUS = ['pending', 'processed', 'not_applicable'] as const;
const refundState = (status: string | null): (typeof REFUND_STATUS)[number] => (!status ? 'not_applicable' : status === 'paid' ? 'processed' : 'pending');

export default function returnRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['returns'];
  const canReturn = [requirePermission('customers:write'), requirePermission('refunds:request')];

  // Bank details collected at onboarding (or added later for rentals converted without them).
  r.put('/api/rentals/:id/bank-details', {
    preHandler: requirePermission('customers:write'),
    schema: { tags, params: Id, body: Bank, response: { 204: z.null(), 404: ErrorBody, 409: ErrorBody, 503: ErrorBody } },
  }, async (req, reply) => {
    const [x] = await db.select().from(rentals).where(andAll(eq(rentals.id, req.params.id), inBranch(rentals.branch, req.user!)));
    if (!x) throw notFound();
    if (x.status === 'returned') throw new HttpError(409, 'already_returned', 'This rental is already returned');
    await db.update(rentals).set({ bankDetailsEnc: encrypt(req.body), bankAccountLast4: req.body.accountNumber.slice(-4) }).where(eq(rentals.id, x.id));
    await audit(req.user!.id, 'update', 'rental_bank_details', x.id); // never the details themselves
    return reply.code(204).send(null);
  });

  r.post('/api/rentals/:id/return', {
    preHandler: canReturn,
    schema: {
      tags, params: Id,
      body: z.object({
        returnedOn: DateStr.default(todayIST), machineCondition: z.enum(CONDITIONS),
        refundAmount: z.number().int().min(0).optional(), // defaults to the full deposit; lower = partial / deductions
        refundStatus: z.enum(REFUND_STATUS).default('pending'),
        neftUtr: z.string().trim().min(6).max(40).optional(), refundedOn: DateStr.optional(), // only for 'processed'
        remarks: z.string().max(1000).optional(),
        bank: Bank.optional(), // only needed if none was collected at onboarding
      }),
      response: { 201: z.object({ rentalId: z.uuid(), refundId: z.uuid().nullable(), refundAmount: z.number() }), 400: ErrorBody, 403: ErrorBody, 404: ErrorBody, 409: ErrorBody, 503: ErrorBody },
    },
  }, async (req, reply) => {
    const b = req.body;
    const [x] = await db.select().from(rentals).where(andAll(eq(rentals.id, req.params.id), inBranch(rentals.branch, req.user!)));
    if (!x) throw notFound();
    if (x.status === 'returned') throw new HttpError(409, 'already_returned', 'This machine is already returned');
    if (b.returnedOn < x.startDate) throw new HttpError(400, 'bad_dates', 'Return date is before the rental start date');
    const refundAmount = b.refundStatus === 'not_applicable' ? 0 : b.refundAmount ?? x.deposit;
    if (refundAmount > x.deposit) throw new HttpError(400, 'refund_exceeds_deposit', 'Refund is more than the deposit');
    if (b.refundStatus === 'processed') {
      if (!req.user!.permissions.includes('refunds:approve')) throw new HttpError(403, 'forbidden', 'Only a refund approver can mark a refund as processed');
      if (!b.neftUtr || !b.refundedOn) throw new HttpError(400, 'refund_reference_required', 'Enter the bank reference and the refund date');
    }
    let bankEnc = x.bankDetailsEnc, last4 = x.bankAccountLast4;
    if (b.bank) { bankEnc = encrypt(b.bank); last4 = b.bank.accountNumber.slice(-4); }
    if (b.refundStatus !== 'not_applicable' && !bankEnc) throw new HttpError(400, 'bank_required', 'Enter the patient bank details to raise the refund');
    const refundId = await db.transaction(async (tx) => {
      await tx.update(rentals).set({ status: 'returned', returnedOn: b.returnedOn, machineCondition: b.machineCondition, returnRemarks: b.remarks, bankDetailsEnc: bankEnc, bankAccountLast4: last4 }).where(eq(rentals.id, x.id));
      await tx.update(tasks).set({ status: 'cancelled', note: 'Machine returned' }).where(and(eq(tasks.subjectType, 'rental'), eq(tasks.subjectId, x.id), inArray(tasks.status, ['open', 'snoozed'])));
      if (b.refundStatus === 'not_applicable') return null;
      const gap = x.deposit - refundAmount;
      const [rf] = await tx.insert(refunds).values({
        subjectType: 'rental', subjectId: x.id, patientId: x.patientId, branch: x.branch, reason: 'Machine returned', returnedOn: b.returnedOn, collectedBy: req.user!.id, problems: b.remarks,
        depositAmount: x.deposit, deductions: gap > 0 ? [{ type: 'other', amount: gap, note: 'Adjusted at return' }] : [], refundAmount, bankDetailsEnc: bankEnc!, bankAccountLast4: last4!, createdBy: req.user!.id,
        ...(b.refundStatus === 'processed' ? { status: 'paid', approvedBy: req.user!.id, approvedAt: new Date(), neftUtr: b.neftUtr, refundedOn: b.refundedOn } : {}),
      }).returning({ id: refunds.id });
      return rf.id;
    });
    await audit(req.user!.id, 'update', 'rental', x.id, { returned: { returnedOn: b.returnedOn, machineCondition: b.machineCondition, refundAmount, refundStatus: b.refundStatus } });
    return reply.code(201).send({ rentalId: x.id, refundId, refundAmount });
  });

  // ---- returned patients ----
  const ReturnOut = z.object({
    rentalId: z.uuid(), patientName: z.string(), patientPhone: z.string(), branch: BranchEnum, machine: z.string().nullable(), serialNo: z.string().nullable(), startDate: z.string(), returnedOn: z.string(),
    tenure: z.string(), deposit: z.number(), refundAmount: z.number(), machineCondition: z.string(), refundStatus: z.enum(REFUND_STATUS), remarks: z.string().nullable(),
  });
  const rows = (q: { from?: string; to?: string; q?: string; refundStatus?: (typeof REFUND_STATUS)[number]; condition?: (typeof CONDITIONS)[number] }, user: Parameters<typeof inBranch>[1]) => {
    const term = q.q?.trim();
    const where = andAll(eq(rentals.status, 'returned'), inBranch(rentals.branch, user),
      q.from ? sql`${rentals.returnedOn} >= ${q.from}` : undefined, q.to ? sql`${rentals.returnedOn} <= ${q.to}` : undefined,
      q.condition ? eq(rentals.machineCondition, q.condition) : undefined,
      q.refundStatus === 'not_applicable' ? sql`${refunds.id} is null` : q.refundStatus === 'processed' ? eq(refunds.status, 'paid') : q.refundStatus === 'pending' ? inArray(refunds.status, ['pending', 'approved']) : undefined,
      term ? or(ilike(patients.name, `%${term}%`), ilike(patients.phone, `%${term.replace(/\D/g, '') || term}%`)) : undefined);
    return db.select({ x: rentals, name: patients.name, phone: patients.phone, rf: refunds }).from(rentals).innerJoin(patients, eq(patients.id, rentals.patientId))
      .leftJoin(refunds, and(eq(refunds.subjectId, rentals.id), sql`${refunds.status} <> 'rejected'`)).where(where).orderBy(desc(rentals.returnedOn), desc(rentals.updatedAt));
  };
  const Filters = z.object({ from: DateStr.optional(), to: DateStr.optional(), q: z.string().optional(), refundStatus: z.enum(REFUND_STATUS).optional(), condition: z.enum(CONDITIONS).optional() });

  r.get('/api/returns', {
    preHandler: requirePermission('customers:read'),
    schema: { tags, querystring: Page.extend(Filters.shape), response: { 200: listOf(ReturnOut) } },
  }, async (req) => {
    const all = await rows(req.query, req.user!);
    const page = all.slice(offsetOf(req.query), offsetOf(req.query) + req.query.pageSize);
    return {
      total: all.length,
      items: page.map(({ x, name, phone, rf }) => ({ rentalId: x.id, patientName: name, patientPhone: phone, branch: x.branch, machine: x.machine, serialNo: x.serialNo, startDate: x.startDate, returnedOn: x.returnedOn!,
        tenure: x.tenure, deposit: x.deposit, refundAmount: rf?.refundAmount ?? 0, machineCondition: x.machineCondition ?? '', refundStatus: refundState(rf?.status ?? null), remarks: x.returnRemarks })),
    };
  });

  // Daily report as CSV (opens in Excel). Includes bank details, so it needs its own permission and every download is audit-logged.
  const cell = (v: unknown) => { const t = String(v ?? ''); return /[",\n\r]/.test(t) || /^[=+\-@]/.test(t) ? `"${(/^[=+\-@]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"` : t; };
  r.get('/api/returns/report.csv', {
    preHandler: requirePermission('returns:report'),
    schema: { tags, querystring: z.object({ date: DateStr }) }, // text/csv: no JSON response schema
  }, async (req, reply) => {
    const data = await rows({ from: req.query.date, to: req.query.date }, req.user!);
    const header = ['Patient Name', 'WhatsApp Number', 'Machine', 'Machine Number / Serial Number', 'Rental Start Date', 'Actual Return Date', 'Rental Tenure', 'Deposit Amount', 'Refund Amount', 'Machine Condition', 'Refund Status',
      'Bank Account Holder Name', 'Bank Account Number', 'Bank Name', 'IFSC Code', 'Remarks'];
    const tenure = { '15_days': '15 days', '1_month': '1 month' } as Record<string, string>;
    const cond = { good: 'Good Condition', damaged: 'Damaged', needs_servicing: 'Requires Servicing' } as Record<string, string>;
    const state = { pending: 'Refund Pending', processed: 'Refund Processed', not_applicable: 'Refund Not Applicable' };
    const lines = data.map(({ x, name, phone, rf }) => {
      const bank = x.bankDetailsEnc ? decrypt(x.bankDetailsEnc) : null;
      return [name, phone, x.machine, x.serialNo, x.startDate, x.returnedOn, tenure[x.tenure], x.deposit, rf?.refundAmount ?? 0, cond[x.machineCondition ?? ''] ?? x.machineCondition, state[refundState(rf?.status ?? null)],
        bank?.accountName, bank?.accountNumber, bank?.bankName, bank?.ifsc, x.returnRemarks].map(cell).join(',');
    });
    await audit(req.user!.id, 'view_sensitive', 'return_report', null, { date: req.query.date, rows: data.length });
    return reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="returns-${req.query.date}.csv"`)
      .send('﻿' + [header.join(','), ...lines].join('\r\n') + '\r\n'); // BOM so Excel reads UTF-8
  });
}
