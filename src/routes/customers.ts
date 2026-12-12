import { count, desc, eq, ilike, isNull, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission } from '../auth/session.js';
import { db, schema } from '../db/index.js';
import { andAll, audit, BranchEnum, DateStr, ErrorBody, HttpError, Id, inBranch, listOf, notFound, offsetOf, Page, PhoneIn } from '../lib.js';
import { regenerate } from '../tasks.js';

const { patients, rentals, sales, sleepStudies, doctors } = schema;
const Who = { patientName: patients.name, patientPhone: patients.phone, doctorName: doctors.name };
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
  });
  const rentalSel = () => db.select({ x: rentals, ...Who }).from(rentals).innerJoin(patients, eq(patients.id, rentals.patientId)).leftJoin(doctors, eq(doctors.id, rentals.doctorId));
  const toRental = ({ x, patientName, patientPhone, doctorName }: Awaited<ReturnType<typeof rentalSel>>[number]) => ({
    id: x.id, leadId: x.leadId, patientId: x.patientId, patientName, patientPhone, branch: x.branch, startDate: x.startDate, endDate: x.endDate,
    monthlyRent: x.monthlyRent, deposit: x.deposit, status: x.status, doctorId: x.doctorId, doctorName,
  });
  r.get('/api/rentals', { preHandler: read, schema: { tags, querystring: Q.extend({ status: z.enum(['active', 'ended']).optional() }), response: { 200: listOf(RentalOut) } } }, async (req) => {
    const where = andAll(inBranch(rentals.branch, req.user!), req.query.status ? eq(rentals.status, req.query.status) : undefined, search(req.query.q));
    const rows = await rentalSel().where(where).orderBy(rentals.endDate).limit(req.query.pageSize).offset(offsetOf(req.query));
    const [{ n }] = await db.select({ n: count() }).from(rentals).innerJoin(patients, eq(patients.id, rentals.patientId)).where(where);
    return { total: n, items: rows.map(toRental) };
  });
  const oneRental = async (id: string, user: Parameters<typeof inBranch>[1]) => {
    const [row] = await rentalSel().where(andAll(eq(rentals.id, id), inBranch(rentals.branch, user)));
    if (!row) throw notFound();
    return row;
  };
  r.get('/api/rentals/:id', { preHandler: read, schema: { tags, params: Id, response: { 200: RentalOut, 404: ErrorBody } } }, async (req) => toRental(await oneRental(req.params.id, req.user!)));
  r.patch('/api/rentals/:id', {
    preHandler: write,
    schema: { tags, params: Id, body: z.object({ endDate: DateStr.optional(), status: z.enum(['active', 'ended']).optional(), monthlyRent: z.number().int().min(0).optional(), deposit: z.number().int().min(0).optional() }), response: { 200: RentalOut, 404: ErrorBody, 409: ErrorBody } },
  }, async (req) => {
    const cur = (await oneRental(req.params.id, req.user!)).x;
    if (req.body.endDate && req.body.endDate < cur.startDate) throw new HttpError(400, 'bad_dates', 'End date is before start date');
    await db.update(rentals).set(req.body).where(eq(rentals.id, cur.id));
    await audit(req.user!.id, 'update', 'rental', cur.id, { from: { endDate: cur.endDate, status: cur.status }, to: req.body });
    await regenerate('rental', cur.id); // extension / early end re-plans the reminders
    return toRental(await oneRental(cur.id, req.user!));
  });

  // ---- sales ----
  const SaleOut = z.object({
    id: z.uuid(), leadId: z.uuid().nullable(), patientId: z.uuid(), patientName: z.string(), patientPhone: z.string(), branch: BranchEnum,
    soldOn: z.string(), machinePrice: z.number(), consumables: z.string().nullable(), doctorId: z.uuid().nullable(), doctorName: z.string().nullable(),
  });
  const saleSel = () => db.select({ x: sales, ...Who }).from(sales).innerJoin(patients, eq(patients.id, sales.patientId)).leftJoin(doctors, eq(doctors.id, sales.doctorId));
  const toSale = ({ x, patientName, patientPhone, doctorName }: Awaited<ReturnType<typeof saleSel>>[number]) => ({
    id: x.id, leadId: x.leadId, patientId: x.patientId, patientName, patientPhone, branch: x.branch, soldOn: x.soldOn, machinePrice: x.machinePrice, consumables: x.consumables, doctorId: x.doctorId, doctorName,
  });
  r.get('/api/sales', { preHandler: read, schema: { tags, querystring: Q, response: { 200: listOf(SaleOut) } } }, async (req) => {
    const where = andAll(inBranch(sales.branch, req.user!), search(req.query.q));
    const rows = await saleSel().where(where).orderBy(desc(sales.soldOn)).limit(req.query.pageSize).offset(offsetOf(req.query));
    const [{ n }] = await db.select({ n: count() }).from(sales).innerJoin(patients, eq(patients.id, sales.patientId)).where(where);
    return { total: n, items: rows.map(toSale) };
  });
  const oneSale = async (id: string, user: Parameters<typeof inBranch>[1]) => {
    const [row] = await saleSel().where(andAll(eq(sales.id, id), inBranch(sales.branch, user)));
    if (!row) throw notFound();
    return row;
  };
  r.get('/api/sales/:id', { preHandler: read, schema: { tags, params: Id, response: { 200: SaleOut, 404: ErrorBody } } }, async (req) => toSale(await oneSale(req.params.id, req.user!)));
  r.patch('/api/sales/:id', {
    preHandler: write,
    schema: { tags, params: Id, body: z.object({ machinePrice: z.number().int().min(0).optional(), consumables: z.string().optional() }), response: { 200: SaleOut, 404: ErrorBody } },
  }, async (req) => {
    const cur = (await oneSale(req.params.id, req.user!)).x;
    await db.update(sales).set(req.body).where(eq(sales.id, cur.id));
    await audit(req.user!.id, 'update', 'sale', cur.id, req.body);
    return toSale(await oneSale(cur.id, req.user!));
  });

  // ---- sleep studies ----
  const StudyOut = z.object({
    id: z.uuid(), leadId: z.uuid().nullable(), patientId: z.uuid(), patientName: z.string(), patientPhone: z.string(), branch: BranchEnum,
    scheduledAt: z.string().nullable(), doneOn: z.string().nullable(), price: z.number().nullable(), doctorId: z.uuid().nullable(), doctorName: z.string().nullable(),
  });
  const studySel = () => db.select({ x: sleepStudies, ...Who }).from(sleepStudies).innerJoin(patients, eq(patients.id, sleepStudies.patientId)).leftJoin(doctors, eq(doctors.id, sleepStudies.doctorId));
  const toStudy = ({ x, patientName, patientPhone, doctorName }: Awaited<ReturnType<typeof studySel>>[number]) => ({
    id: x.id, leadId: x.leadId, patientId: x.patientId, patientName, patientPhone, branch: x.branch, scheduledAt: x.scheduledAt?.toISOString() ?? null, doneOn: x.doneOn, price: x.price, doctorId: x.doctorId, doctorName,
  });
  r.get('/api/sleep-studies', { preHandler: read, schema: { tags, querystring: Q, response: { 200: listOf(StudyOut) } } }, async (req) => {
    const where = andAll(inBranch(sleepStudies.branch, req.user!), search(req.query.q));
    const rows = await studySel().where(where).orderBy(desc(sleepStudies.createdAt)).limit(req.query.pageSize).offset(offsetOf(req.query));
    const [{ n }] = await db.select({ n: count() }).from(sleepStudies).innerJoin(patients, eq(patients.id, sleepStudies.patientId)).where(where);
    return { total: n, items: rows.map(toStudy) };
  });
  const oneStudy = async (id: string, user: Parameters<typeof inBranch>[1]) => {
    const [row] = await studySel().where(andAll(eq(sleepStudies.id, id), inBranch(sleepStudies.branch, user)));
    if (!row) throw notFound();
    return row;
  };
  r.get('/api/sleep-studies/:id', { preHandler: read, schema: { tags, params: Id, response: { 200: StudyOut, 404: ErrorBody } } }, async (req) => toStudy(await oneStudy(req.params.id, req.user!)));
  r.patch('/api/sleep-studies/:id', {
    preHandler: write,
    schema: { tags, params: Id, body: z.object({ doneOn: DateStr.optional(), scheduledAt: z.iso.datetime().optional(), price: z.number().int().min(0).optional() }), response: { 200: StudyOut, 404: ErrorBody } },
  }, async (req) => {
    const cur = (await oneStudy(req.params.id, req.user!)).x;
    await db.update(sleepStudies).set({ ...req.body, scheduledAt: req.body.scheduledAt ? new Date(req.body.scheduledAt) : undefined }).where(eq(sleepStudies.id, cur.id));
    await audit(req.user!.id, 'update', 'sleep_study', cur.id, req.body);
    await regenerate('sleep_study', cur.id); // marking done starts the follow-up calls
    return toStudy(await oneStudy(cur.id, req.user!));
  });
}
