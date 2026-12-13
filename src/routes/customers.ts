import { count, desc, eq, ilike, isNull, lte, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission } from '../auth/session.js';
import { db, schema } from '../db/index.js';
import { andAll, audit, BranchEnum, DateStr, ErrorBody, HttpError, Id, inBranch, listOf, notFound, offsetOf, Page, PhoneIn, todayIST } from '../lib.js';
import { addDays, completeService, regenerate, TENURES } from '../tasks.js';
import { lastRent, nextDue } from '../rentalSql.js';
import { docKinds } from './documents.js';

const { patients, rentals, sales, sleepStudies, doctors } = schema;
const Who = { patientName: patients.name, patientPhone: patients.phone, doctorName: doctors.name };
const Accessory = z.object({ name: z.string().trim().min(1).max(60), amount: z.number().int().min(0) });
const Q = Page.extend({ q: z.string().optional(), branch: BranchEnum.optional() });

export default function customerRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['customers'];
  const read = requirePermission('customers:read');
  const write = requirePermission('customers:write');
  const search = (q?: string) => q?.trim() ? or(ilike(patients.name, `%${q.trim()}%`), ilike(patients.phone, `%${q.trim().replace(/\D/g, '') || q.trim()}%`)) : undefined;

  // ---- patients ----
  const PatientOut = z.object({ id: z.uuid(), name: z.string(), phone: z.string(), area: z.string().nullable(), address: z.string().nullable(), branch: BranchEnum, createdAt: z.string() });
  const toPatient = (p: typeof patients.$inferSelect) => ({ id: p.id, name: p.name, phone: p.phone, area: p.area, address: p.address, branch: p.branch, createdAt: p.createdAt.toISOString() });
  const patientScope = (user: Parameters<typeof inBranch>[1], id?: string) => andAll(isNull(patients.deletedAt), inBranch(patients.branch, user), id ? eq(patients.id, id) : undefined);

  r.get('/api/patients', { preHandler: read, schema: { tags, querystring: Q, response: { 200: listOf(PatientOut) } } }, async (req) => {
    const where = andAll(patientScope(req.user!), search(req.query.q));
    const rows = await db.select().from(patients).where(where).orderBy(desc(patients.createdAt)).limit(req.query.pageSize).offset(offsetOf(req.query));
    const [{ n }] = await db.select({ n: count() }).from(patients).where(where);
    return { total: n, items: rows.map(toPatient) };
  });
  r.get('/api/patients/:id', { preHandler: read, schema: { tags, params: Id, response: { 200: PatientOut, 404: ErrorBody } } }, async (req) => {
    const [p] = await db.select().from(patients).where(patientScope(req.user!, req.params.id));
    if (!p) throw notFound();
    return toPatient(p);
  });
  r.patch('/api/patients/:id', {
    preHandler: write,
    schema: { tags, params: Id, body: z.object({ name: z.string().min(1).optional(), phone: PhoneIn.optional(), area: z.string().optional(), address: z.string().optional() }), response: { 200: PatientOut, 404: ErrorBody } },
  }, async (req) => {
    const [p] = await db.update(patients).set(req.body).where(patientScope(req.user!, req.params.id)).returning();
    if (!p) throw notFound();
    await audit(req.user!.id, 'update', 'patient', p.id, req.body);
    return toPatient(p);
  });

  // ---- rentals ----
  const RentalOut = z.object({
    id: z.uuid(), leadId: z.uuid().nullable(), patientId: z.uuid(), patientName: z.string(), patientPhone: z.string(), branch: BranchEnum,
    startDate: z.string(), endDate: z.string(), monthlyRent: z.number(), deposit: z.number(), status: z.string(), doctorId: z.uuid().nullable(), doctorName: z.string().nullable(),
    tenure: z.enum(TENURES), accessories: z.array(Accessory), machine: z.string().nullable(), serialNo: z.string().nullable(), remarks: z.string().nullable(), bankOnFile: z.boolean(),
    nextPaymentDue: z.string(), paymentStatus: z.enum(['unpaid', 'paid', 'due']), returnedOn: z.string().nullable(), machineCondition: z.string().nullable(), documents: z.array(z.string()),
  });
  const rentalSel = () => db.select({ x: rentals, ...Who, lastRent, nextDue }).from(rentals).innerJoin(patients, eq(patients.id, rentals.patientId)).leftJoin(doctors, eq(doctors.id, rentals.doctorId));
  type RentalRow = Awaited<ReturnType<typeof rentalSel>>[number];
  const toRental = ({ x, patientName, patientPhone, doctorName, lastRent: lr, nextDue: nd }: RentalRow, docs: Map<string, string[]>) => ({
    id: x.id, leadId: x.leadId, patientId: x.patientId, patientName, patientPhone, branch: x.branch, startDate: x.startDate, endDate: x.endDate,
    monthlyRent: x.monthlyRent, deposit: x.deposit, status: x.status, doctorId: x.doctorId, doctorName,
    tenure: x.tenure as (typeof TENURES)[number], accessories: x.accessories as z.infer<typeof Accessory>[], machine: x.machine, serialNo: x.serialNo, remarks: x.remarks, bankOnFile: !!x.bankDetailsEnc,
    nextPaymentDue: nd, paymentStatus: (!lr ? 'unpaid' : nd > todayIST() ? 'paid' : 'due') as 'unpaid' | 'paid' | 'due',
    returnedOn: x.returnedOn, machineCondition: x.machineCondition, documents: docs.get(x.id) ?? [],
  });
  r.get('/api/rentals', {
    preHandler: read,
    schema: { tags, querystring: Q.extend({ status: z.enum(['active', 'ended', 'returned']).optional(), endingWithinDays: z.coerce.number().int().min(0).max(60).optional(), paymentDue: z.enum(['true']).optional() }), response: { 200: listOf(RentalOut) } },
  }, async (req) => {
    const q = req.query; const today = todayIST();
    const where = andAll(inBranch(rentals.branch, req.user!), q.status ? eq(rentals.status, q.status) : undefined, search(q.q),
      q.endingWithinDays !== undefined ? andAll(eq(rentals.status, 'active'), lte(rentals.endDate, addDays(today, q.endingWithinDays))) : undefined,
      q.paymentDue ? andAll(eq(rentals.status, 'active'), sql`${nextDue} <= ${today}`) : undefined);
    const rows = await rentalSel().where(where).orderBy(rentals.endDate).limit(q.pageSize).offset(offsetOf(q));
    const [{ n }] = await db.select({ n: count() }).from(rentals).innerJoin(patients, eq(patients.id, rentals.patientId)).where(where);
    const docs = await docKinds('rental', rows.map((x) => x.x.id));
    return { total: n, items: rows.map((x) => toRental(x, docs)) };
  });
  const oneRental = async (id: string, user: Parameters<typeof inBranch>[1]) => {
    const [row] = await rentalSel().where(andAll(eq(rentals.id, id), inBranch(rentals.branch, user)));
    if (!row) throw notFound();
    return row;
  };
  const rentalOut = async (id: string, user: Parameters<typeof inBranch>[1]) => toRental(await oneRental(id, user), await docKinds('rental', [id]));
  r.get('/api/rentals/:id', { preHandler: read, schema: { tags, params: Id, response: { 200: RentalOut, 404: ErrorBody } } }, async (req) => rentalOut(req.params.id, req.user!));
  r.patch('/api/rentals/:id', {
    preHandler: write,
    schema: { tags, params: Id, body: z.object({
      endDate: DateStr.optional(), status: z.enum(['active', 'ended']).optional(), monthlyRent: z.number().int().min(0).optional(), deposit: z.number().int().min(0).optional(),
      tenure: z.enum(TENURES).optional(), machine: z.string().max(120).optional(), serialNo: z.string().max(80).optional(), remarks: z.string().max(1000).optional(),
      accessories: z.array(Accessory).max(10).optional(),
    }), response: { 200: RentalOut, 404: ErrorBody, 409: ErrorBody } },
  }, async (req) => {
    const cur = (await oneRental(req.params.id, req.user!)).x;
    if (cur.status === 'returned') throw new HttpError(409, 'already_returned', 'A returned rental cannot be changed');
    if (req.body.endDate && req.body.endDate < cur.startDate) throw new HttpError(400, 'bad_dates', 'End date is before start date');
    await db.update(rentals).set(req.body).where(eq(rentals.id, cur.id));
    await audit(req.user!.id, 'update', 'rental', cur.id, { from: { endDate: cur.endDate, status: cur.status }, to: req.body });
    await regenerate('rental', cur.id); // extension / early end re-plans the reminders
    return rentalOut(cur.id, req.user!);
  });

  // ---- sales ----
  const paid = sql<number>`(select coalesce(sum(amount), 0)::int from payments where payments.subject_id = ${sales.id} and payments.kind = 'sale')`;
  const SaleOut = z.object({
    id: z.uuid(), leadId: z.uuid().nullable(), patientId: z.uuid(), patientName: z.string(), patientPhone: z.string(), branch: BranchEnum,
    soldOn: z.string(), machinePrice: z.number(), consumables: z.string().nullable(), doctorId: z.uuid().nullable(), doctorName: z.string().nullable(),
    machine: z.string().nullable(), serialNo: z.string().nullable(), remarks: z.string().nullable(), lastServiceOn: z.string().nullable(), nextServiceOn: z.string().nullable(),
    serviceStatus: z.enum(['ok', 'due_soon', 'overdue']), amountPaid: z.number(), paymentStatus: z.enum(['unpaid', 'partial', 'paid']), documents: z.array(z.string()),
  });
  const saleSel = () => db.select({ x: sales, ...Who, paid }).from(sales).innerJoin(patients, eq(patients.id, sales.patientId)).leftJoin(doctors, eq(doctors.id, sales.doctorId));
  const toSale = ({ x, patientName, patientPhone, doctorName, paid: p }: Awaited<ReturnType<typeof saleSel>>[number], docs: Map<string, string[]>) => {
    const today = todayIST();
    return {
      id: x.id, leadId: x.leadId, patientId: x.patientId, patientName, patientPhone, branch: x.branch, soldOn: x.soldOn, machinePrice: x.machinePrice, consumables: x.consumables, doctorId: x.doctorId, doctorName,
      machine: x.machine, serialNo: x.serialNo, remarks: x.remarks, lastServiceOn: x.lastServiceOn, nextServiceOn: x.nextServiceOn,
      serviceStatus: (!x.nextServiceOn || x.nextServiceOn > addDays(today, 30) ? 'ok' : x.nextServiceOn < today ? 'overdue' : 'due_soon') as 'ok' | 'due_soon' | 'overdue',
      amountPaid: p, paymentStatus: (p <= 0 ? 'unpaid' : p >= x.machinePrice ? 'paid' : 'partial') as 'unpaid' | 'partial' | 'paid', documents: docs.get(x.id) ?? [],
    };
  };
  r.get('/api/sales', { preHandler: read, schema: { tags, querystring: Q.extend({ serviceDue: z.enum(['true']).optional() }), response: { 200: listOf(SaleOut) } } }, async (req) => {
    const where = andAll(inBranch(sales.branch, req.user!), search(req.query.q), req.query.serviceDue ? lte(sales.nextServiceOn, addDays(todayIST(), 30)) : undefined);
    const rows = await saleSel().where(where).orderBy(desc(sales.soldOn)).limit(req.query.pageSize).offset(offsetOf(req.query));
    const [{ n }] = await db.select({ n: count() }).from(sales).innerJoin(patients, eq(patients.id, sales.patientId)).where(where);
    const docs = await docKinds('sale', rows.map((x) => x.x.id));
    return { total: n, items: rows.map((x) => toSale(x, docs)) };
  });
  const oneSale = async (id: string, user: Parameters<typeof inBranch>[1]) => {
    const [row] = await saleSel().where(andAll(eq(sales.id, id), inBranch(sales.branch, user)));
    if (!row) throw notFound();
    return row;
  };
  const saleOut = async (id: string, user: Parameters<typeof inBranch>[1]) => toSale(await oneSale(id, user), await docKinds('sale', [id]));
  r.get('/api/sales/:id', { preHandler: read, schema: { tags, params: Id, response: { 200: SaleOut, 404: ErrorBody } } }, async (req) => saleOut(req.params.id, req.user!));
  r.patch('/api/sales/:id', {
    preHandler: write,
    schema: { tags, params: Id, body: z.object({ machinePrice: z.number().int().min(0).optional(), consumables: z.string().optional(), machine: z.string().max(120).optional(), serialNo: z.string().max(80).optional(), remarks: z.string().max(1000).optional() }), response: { 200: SaleOut, 404: ErrorBody } },
  }, async (req) => {
    const cur = (await oneSale(req.params.id, req.user!)).x;
    await db.update(sales).set(req.body).where(eq(sales.id, cur.id));
    await audit(req.user!.id, 'update', 'sale', cur.id, req.body);
    return saleOut(cur.id, req.user!);
  });
  // Service follow-up done: next one is 6 months after the service date.
  r.post('/api/sales/:id/service-done', {
    preHandler: write,
    schema: { tags, params: Id, body: z.object({ doneOn: DateStr.optional() }).default({}), response: { 200: SaleOut, 404: ErrorBody } },
  }, async (req) => {
    const cur = (await oneSale(req.params.id, req.user!)).x;
    const doneOn = req.body.doneOn ?? todayIST();
    await completeService(cur.id, doneOn, req.user!.id);
    await audit(req.user!.id, 'update', 'sale', cur.id, { serviceDoneOn: doneOn });
    return saleOut(cur.id, req.user!);
  });

  // ---- sleep studies ----
  const StudyOut = z.object({
    id: z.uuid(), leadId: z.uuid().nullable(), patientId: z.uuid(), patientName: z.string(), patientPhone: z.string(), branch: BranchEnum,
    scheduledAt: z.string().nullable(), doneOn: z.string().nullable(), price: z.number().nullable(), doctorId: z.uuid().nullable(), doctorName: z.string().nullable(),
    equipment: z.string().nullable(), remarks: z.string().nullable(), age: z.number().nullable(), weightKg: z.number().nullable(), height: z.string().nullable(), status: z.enum(['scheduled', 'done']), documents: z.array(z.string()),
  });
  const studySel = () => db.select({ x: sleepStudies, ...Who }).from(sleepStudies).innerJoin(patients, eq(patients.id, sleepStudies.patientId)).leftJoin(doctors, eq(doctors.id, sleepStudies.doctorId));
  const toStudy = ({ x, patientName, patientPhone, doctorName }: Awaited<ReturnType<typeof studySel>>[number], docs: Map<string, string[]>) => ({
    id: x.id, leadId: x.leadId, patientId: x.patientId, patientName, patientPhone, branch: x.branch, scheduledAt: x.scheduledAt?.toISOString() ?? null, doneOn: x.doneOn, price: x.price, doctorId: x.doctorId, doctorName,
    equipment: x.equipment, remarks: x.remarks, age: x.age, weightKg: x.weightKg, height: x.height, status: (x.doneOn ? 'done' : 'scheduled') as 'scheduled' | 'done', documents: docs.get(x.id) ?? [],
  });
  r.get('/api/sleep-studies', { preHandler: read, schema: { tags, querystring: Q.extend({ status: z.enum(['scheduled', 'done']).optional() }), response: { 200: listOf(StudyOut) } } }, async (req) => {
    const where = andAll(inBranch(sleepStudies.branch, req.user!), search(req.query.q), req.query.status === 'done' ? sql`${sleepStudies.doneOn} is not null` : req.query.status === 'scheduled' ? sql`${sleepStudies.doneOn} is null` : undefined);
    const rows = await studySel().where(where).orderBy(desc(sleepStudies.createdAt)).limit(req.query.pageSize).offset(offsetOf(req.query));
    const [{ n }] = await db.select({ n: count() }).from(sleepStudies).innerJoin(patients, eq(patients.id, sleepStudies.patientId)).where(where);
    const docs = await docKinds('sleep_study', rows.map((x) => x.x.id));
    return { total: n, items: rows.map((x) => toStudy(x, docs)) };
  });
  const oneStudy = async (id: string, user: Parameters<typeof inBranch>[1]) => {
    const [row] = await studySel().where(andAll(eq(sleepStudies.id, id), inBranch(sleepStudies.branch, user)));
    if (!row) throw notFound();
    return row;
  };
  const studyOut = async (id: string, user: Parameters<typeof inBranch>[1]) => toStudy(await oneStudy(id, user), await docKinds('sleep_study', [id]));
  r.get('/api/sleep-studies/:id', { preHandler: read, schema: { tags, params: Id, response: { 200: StudyOut, 404: ErrorBody } } }, async (req) => studyOut(req.params.id, req.user!));
  r.patch('/api/sleep-studies/:id', {
    preHandler: write,
    schema: { tags, params: Id, body: z.object({ doneOn: DateStr.optional(), scheduledAt: z.iso.datetime().optional(), price: z.number().int().min(0).optional(), equipment: z.string().max(120).optional(), remarks: z.string().max(1000).optional(), age: z.number().int().min(0).max(120).optional(), weightKg: z.number().int().min(1).max(400).optional(), height: z.string().trim().max(20).optional() }), response: { 200: StudyOut, 404: ErrorBody } },
  }, async (req) => {
    const cur = (await oneStudy(req.params.id, req.user!)).x;
    await db.update(sleepStudies).set({ ...req.body, scheduledAt: req.body.scheduledAt ? new Date(req.body.scheduledAt) : undefined }).where(eq(sleepStudies.id, cur.id));
    await audit(req.user!.id, 'update', 'sleep_study', cur.id, req.body);
    await regenerate('sleep_study', cur.id); // marking done starts the follow-up calls
    return studyOut(cur.id, req.user!);
  });
}
