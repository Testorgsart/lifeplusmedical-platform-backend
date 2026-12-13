import { and, count, desc, eq, gte, ilike, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { branchScope, requirePermission } from '../auth/session.js';
import { db, schema } from '../db/index.js';
import { andAll, audit, branchForCreate, BranchEnum, DateStr, ErrorBody, HttpError, Id, inBranch, listOf, notFound, offsetOf, Page, PhoneIn, requireAny } from '../lib.js';
import { Bank, encrypt } from '../crypto.js';
import { addMonths, addTenure, OPEN_LEAD_STATUSES, regenerate, TENURES } from '../tasks.js';

const { leads, leadEvents, leadDetails, doctors, hospitals, patients, sleepStudies, rentals, sales, tasks, users } = schema;

export const LEAD_TYPES = ['sleep_study', 'rental', 'sale', 'technical_service'] as const;
export const LEAD_SOURCES = ['doctor', 'website', 'google', 'family', 'other'] as const;
// Proposal from docs/open-questions.md Q2 (not yet confirmed by the POC).
export const LEAD_STATUSES = ['new', 'contacted', 'follow_up', 'quoted', 'scheduled', 'converted', 'not_interested', 'lost'] as const;

const LeadOut = z.object({
  id: z.uuid(), phone: z.string(), name: z.string(), area: z.string().nullable(), device: z.string().nullable(),
  type: z.enum(LEAD_TYPES), source: z.enum(LEAD_SOURCES), sourceDoctorId: z.uuid().nullable(), sourceDoctorName: z.string().nullable(),
  branch: BranchEnum, status: z.string(), assignedTo: z.uuid().nullable(), assignedToName: z.string().nullable(),
  nextFollowUpOn: z.string().nullable(), convertedAt: z.string().nullable(), patientId: z.uuid().nullable(), createdAt: z.string(),
  latestNote: z.string().nullable(), // shown as "Remarks" in the leads table
});
const leadRow = { l: leads, doctorName: doctors.name, assigneeName: users.name, latestNote: sql<string | null>`(select body from lead_events where lead_id = ${leads.id} and type = 'note' order by at desc limit 1)` };
type LeadRow = { l: typeof leads.$inferSelect; doctorName: string | null; assigneeName: string | null; latestNote: string | null };
const toLead = ({ l, doctorName, assigneeName, latestNote }: LeadRow) => ({
  id: l.id, phone: l.phone, name: l.name, area: l.area, device: l.device, type: l.type as (typeof LEAD_TYPES)[number],
  source: l.source as (typeof LEAD_SOURCES)[number], sourceDoctorId: l.sourceDoctorId, sourceDoctorName: doctorName,
  branch: l.branch, status: l.status, assignedTo: l.assignedTo, assignedToName: assigneeName,
  nextFollowUpOn: l.nextFollowUpOn, convertedAt: l.convertedAt?.toISOString() ?? null, patientId: l.patientId, createdAt: l.createdAt.toISOString(), latestNote,
});
const selectLeads = () => db.select(leadRow).from(leads).leftJoin(doctors, eq(doctors.id, leads.sourceDoctorId)).leftJoin(users, eq(users.id, leads.assignedTo));

async function getLead(id: string, user: Parameters<typeof inBranch>[1]) {
  const [row] = await selectLeads().where(andAll(eq(leads.id, id), isNull(leads.deletedAt), inBranch(leads.branch, user)));
  if (!row) throw notFound();
  return row;
}

export default function leadRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();

  // ---- hospitals and doctors (minimal master data) ----
  const HospitalOut = z.object({ id: z.uuid(), name: z.string(), region: z.string().nullable(), branch: BranchEnum });
  r.get('/api/hospitals', {
    preHandler: requireAny('enquiry:create', 'leads:read'),
    schema: { tags: ['master-data'], querystring: z.object({ q: z.string().optional() }), response: { 200: z.object({ items: z.array(HospitalOut) }) } },
  }, async (req) => ({
    items: await db.select({ id: hospitals.id, name: hospitals.name, region: hospitals.region, branch: hospitals.branch }).from(hospitals)
      .where(andAll(inBranch(hospitals.branch, req.user!), req.query.q ? ilike(hospitals.name, `%${req.query.q}%`) : undefined)).orderBy(hospitals.name).limit(100),
  }));
  r.post('/api/hospitals', {
    preHandler: requirePermission('leads:write'),
    schema: { tags: ['master-data'], body: z.object({ name: z.string().min(1), region: z.string().optional(), branch: BranchEnum.optional() }), response: { 201: HospitalOut } },
  }, async (req, reply) => {
    const [h] = await db.insert(hospitals).values({ name: req.body.name, region: req.body.region, branch: branchForCreate(req.user!, req.body.branch) }).returning();
    await audit(req.user!.id, 'create', 'hospital', h.id);
    return reply.code(201).send({ id: h.id, name: h.name, region: h.region, branch: h.branch });
  });

  const DoctorOut = z.object({ id: z.uuid(), name: z.string(), designation: z.string().nullable(), phone: z.string().nullable(), hospitalId: z.uuid().nullable(), hospitalName: z.string().nullable(), branch: BranchEnum });
  const doctorSel = () => db.select({ d: doctors, hospitalName: hospitals.name }).from(doctors).leftJoin(hospitals, eq(hospitals.id, doctors.hospitalId));
  const toDoctor = ({ d, hospitalName }: { d: typeof doctors.$inferSelect; hospitalName: string | null }) =>
    ({ id: d.id, name: d.name, designation: d.designation, phone: d.phone, hospitalId: d.hospitalId, hospitalName, branch: d.branch });
  r.get('/api/doctors', {
    preHandler: requireAny('enquiry:create', 'leads:read'),
    schema: { tags: ['master-data'], querystring: z.object({ q: z.string().optional() }), response: { 200: z.object({ items: z.array(DoctorOut) }) } },
  }, async (req) => ({
    items: (await doctorSel().where(andAll(isNull(doctors.deletedAt), inBranch(doctors.branch, req.user!), req.query.q ? ilike(doctors.name, `%${req.query.q}%`) : undefined)).orderBy(doctors.name).limit(30)).map(toDoctor),
  }));
  r.post('/api/doctors', {
    preHandler: requirePermission('leads:write'),
    schema: { tags: ['master-data'], body: z.object({ name: z.string().min(1), designation: z.string().optional(), phone: PhoneIn.optional(), hospitalId: z.uuid().optional(), branch: BranchEnum.optional() }), response: { 201: DoctorOut } },
  }, async (req, reply) => {
    const [d] = await db.insert(doctors).values({ ...req.body, branch: branchForCreate(req.user!, req.body.branch) }).returning();
    await audit(req.user!.id, 'create', 'doctor', d.id);
    return reply.code(201).send(toDoctor((await doctorSel().where(eq(doctors.id, d.id)))[0]));
  });

  // ---- leads ----
  r.get('/api/leads/check-phone', {
    preHandler: requireAny('enquiry:create', 'leads:read'),
    schema: { tags: ['leads'], querystring: z.object({ phone: PhoneIn }), response: { 200: z.object({ items: z.array(z.object({ id: z.uuid(), name: z.string(), status: z.string(), type: z.string(), createdAt: z.string() })) }) } },
  }, async (req) => {
    const rows = await db.select().from(leads).where(andAll(eq(leads.phone, req.query.phone), isNull(leads.deletedAt), inArray(leads.status, OPEN_LEAD_STATUSES), inBranch(leads.branch, req.user!)));
    return { items: rows.map((l) => ({ id: l.id, name: l.name, status: l.status, type: l.type, createdAt: l.createdAt.toISOString() })) };
  });

  r.post('/api/leads', {
    preHandler: requirePermission('enquiry:create'),
    schema: {
      tags: ['leads'],
      body: z.object({
        phone: PhoneIn, name: z.string().min(1).max(120), area: z.string().max(120).optional(), device: z.string().max(120).optional(),
        type: z.enum(LEAD_TYPES), source: z.enum(LEAD_SOURCES), sourceDoctorId: z.uuid().optional(),
        branch: BranchEnum.optional(), nextFollowUpOn: DateStr.optional(),
      }),
      response: { 201: LeadOut, 400: ErrorBody },
    },
  }, async (req, reply) => {
    const b = req.body;
    const branch = branchForCreate(req.user!, b.branch);
    if (b.source === 'doctor') {
      if (!b.sourceDoctorId) throw new HttpError(400, 'doctor_required', 'Pick the referring doctor');
      const [d] = await db.select({ id: doctors.id }).from(doctors).where(and(eq(doctors.id, b.sourceDoctorId), eq(doctors.branch, branch), isNull(doctors.deletedAt)));
      if (!d) throw new HttpError(400, 'unknown_doctor', 'Doctor not found in this branch');
    } else b.sourceDoctorId = undefined;
    const [l] = await db.insert(leads).values({ ...b, branch, createdBy: req.user!.id }).returning();
    await audit(req.user!.id, 'create', 'lead', l.id, { type: l.type, source: l.source, branch });
    await regenerate('lead', l.id);
    return reply.code(201).send(toLead(await getLead(l.id, req.user!)));
  });

  r.get('/api/leads', {
    preHandler: requirePermission('leads:read'),
    schema: {
      tags: ['leads'],
      querystring: Page.extend({
        status: z.string().optional(), type: z.enum(LEAD_TYPES).optional(), source: z.enum(LEAD_SOURCES).optional(), branch: BranchEnum.optional(),
        assignedTo: z.uuid().optional(), followUpFrom: DateStr.optional(), followUpTo: DateStr.optional(), q: z.string().optional(),
      }),
      response: { 200: listOf(LeadOut) },
    },
  }, async (req) => {
    const q = req.query;
    const term = q.q?.trim();
    const where = andAll(
      isNull(leads.deletedAt), inBranch(leads.branch, req.user!),
      !branchScope(req.user!) && q.branch ? eq(leads.branch, q.branch) : undefined,
      q.status === 'open' ? inArray(leads.status, OPEN_LEAD_STATUSES) : q.status ? eq(leads.status, q.status) : undefined, // 'open' = every status that is not yet converted or closed
      q.type ? eq(leads.type, q.type) : undefined, q.source ? eq(leads.source, q.source) : undefined,
      q.assignedTo ? eq(leads.assignedTo, q.assignedTo) : undefined,
      q.followUpFrom ? gte(leads.nextFollowUpOn, q.followUpFrom) : undefined, q.followUpTo ? lte(leads.nextFollowUpOn, q.followUpTo) : undefined,
      term ? or(ilike(leads.name, `%${term}%`), ilike(leads.phone, `%${term.replace(/\D/g, '') || term}%`)) : undefined,
    );
    const rows = await selectLeads().where(where).orderBy(desc(leads.createdAt)).limit(q.pageSize).offset(offsetOf(q));
    const [{ n }] = await db.select({ n: count() }).from(leads).where(where);
    return { total: n, items: rows.map(toLead) };
  });

  const TaskLite = z.object({ id: z.uuid(), title: z.string(), dueOn: z.string(), status: z.string() });
  r.get('/api/leads/:id', {
    preHandler: requirePermission('leads:read'),
    schema: {
      tags: ['leads'], params: Id,
      response: {
        200: LeadOut.extend({
          details: z.object({ preciseLocation: z.string().nullable(), machineDescription: z.string().nullable(), price: z.number().nullable(), rentalPrice: z.number().nullable(), deposit: z.number().nullable(), scheduleAt: z.string().nullable() }).nullable(),
          events: z.array(z.object({ id: z.uuid(), type: z.string(), body: z.string().nullable(), byName: z.string().nullable(), at: z.string() })),
          tasks: z.array(TaskLite),
        }),
        404: ErrorBody,
      },
    },
  }, async (req) => {
    const row = await getLead(req.params.id, req.user!);
    const [d] = await db.select().from(leadDetails).where(eq(leadDetails.leadId, req.params.id));
    const events = await db.select({ e: leadEvents, byName: users.name }).from(leadEvents).leftJoin(users, eq(users.id, leadEvents.by)).where(eq(leadEvents.leadId, req.params.id)).orderBy(desc(leadEvents.at));
    const open = await db.select().from(tasks).where(and(eq(tasks.subjectType, 'lead'), eq(tasks.subjectId, req.params.id), inArray(tasks.status, ['open', 'snoozed']))).orderBy(tasks.dueOn);
    return {
      ...toLead(row),
      details: d ? { preciseLocation: d.preciseLocation, machineDescription: d.machineDescription, price: d.price, rentalPrice: d.rentalPrice, deposit: d.deposit, scheduleAt: d.scheduleAt?.toISOString() ?? null } : null,
      events: events.map(({ e, byName }) => ({ id: e.id, type: e.type, body: e.body, byName, at: e.at.toISOString() })),
      tasks: open.map((t) => ({ id: t.id, title: t.title, dueOn: t.dueOn, status: t.status })),
    };
  });

  r.patch('/api/leads/:id', {
    preHandler: requirePermission('leads:write'),
    schema: {
      tags: ['leads'], params: Id,
      body: z.object({ status: z.enum(LEAD_STATUSES).optional(), nextFollowUpOn: DateStr.nullable().optional(), assignedTo: z.uuid().nullable().optional(), name: z.string().min(1).optional(), area: z.string().optional() }),
      response: { 200: LeadOut, 403: ErrorBody, 404: ErrorBody, 409: ErrorBody },
    },
  }, async (req) => {
    const b = req.body;
    const cur = (await getLead(req.params.id, req.user!)).l;
    if (b.assignedTo !== undefined && !req.user!.permissions.includes('leads:assign')) throw new HttpError(403, 'forbidden', 'leads:assign required');
    if (cur.status === 'converted') throw new HttpError(409, 'already_converted', 'A converted lead cannot be changed');
    if (b.status === 'converted') throw new HttpError(409, 'use_convert', 'Use Convert lead to mark a lead converted');
    if (b.assignedTo) { const [u] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, b.assignedTo), eq(users.active, true))); if (!u) throw new HttpError(400, 'unknown_user', 'User not found'); }
    await db.update(leads).set(b).where(eq(leads.id, cur.id));
    if (b.status && b.status !== cur.status) await db.insert(leadEvents).values({ leadId: cur.id, type: 'status_change', body: `${cur.status} → ${b.status}`, by: req.user!.id });
    await audit(req.user!.id, 'update', 'lead', cur.id, b);
    await regenerate('lead', cur.id);
    return toLead(await getLead(cur.id, req.user!));
  });

  r.put('/api/leads/:id/details', {
    preHandler: requirePermission('leads:write'),
    schema: {
      tags: ['leads'], params: Id,
      body: z.object({ preciseLocation: z.string().optional(), machineDescription: z.string().optional(), price: z.number().int().min(0).optional(), rentalPrice: z.number().int().min(0).optional(), deposit: z.number().int().min(0).optional(), scheduleAt: z.iso.datetime().optional() }),
      response: { 204: z.null(), 404: ErrorBody },
    },
  }, async (req, reply) => {
    await getLead(req.params.id, req.user!);
    const v = { ...req.body, scheduleAt: req.body.scheduleAt ? new Date(req.body.scheduleAt) : undefined };
    await db.insert(leadDetails).values({ leadId: req.params.id, ...v }).onConflictDoUpdate({ target: leadDetails.leadId, set: v });
    await audit(req.user!.id, 'update', 'lead_details', req.params.id, req.body);
    return reply.code(204).send(null);
  });

  r.post('/api/leads/:id/events', {
    preHandler: requirePermission('leads:write'),
    schema: { tags: ['leads'], params: Id, body: z.object({ type: z.enum(['note', 'call', 'message_prepared']), body: z.string().min(1).max(2000) }), response: { 201: z.object({ id: z.uuid() }), 404: ErrorBody } },
  }, async (req, reply) => {
    await getLead(req.params.id, req.user!);
    const [e] = await db.insert(leadEvents).values({ leadId: req.params.id, type: req.body.type, body: req.body.body, by: req.user!.id }).returning({ id: leadEvents.id });
    return reply.code(201).send(e);
  });

  // ---- convert lead -> patient + rental | sale | sleep study ----
  // `name` / `phone` pre-fill from the lead and may be corrected here; the lead itself stays as entered.
  const who = { name: z.string().trim().min(1).max(120).optional(), phone: PhoneIn.optional(), remarks: z.string().max(1000).optional(), doctorId: z.uuid().optional() };
  const Convert = z.discriminatedUnion('type', [
    z.object({ ...who, type: z.literal('rental'), startDate: DateStr, tenure: z.enum(TENURES).default('1_month'), endDate: DateStr.optional(), monthlyRent: z.number().int().min(0), deposit: z.number().int().min(0).default(0), accessories: z.array(z.object({ name: z.string().trim().min(1).max(60), amount: z.number().int().min(0) })).max(10).default([]), machine: z.string().max(120).optional(), serialNo: z.string().max(80).optional(), bank: Bank.optional() }),
    z.object({ ...who, type: z.literal('sale'), soldOn: DateStr, machinePrice: z.number().int().min(0), consumables: z.string().optional(), machine: z.string().max(120).optional(), serialNo: z.string().max(80).optional() }),
    z.object({ ...who, type: z.literal('sleep_study'), scheduledAt: z.iso.datetime().optional(), doneOn: DateStr.optional(), price: z.number().int().min(0).optional(), equipment: z.string().max(120).optional(), age: z.number().int().min(0).max(120).optional(), weightKg: z.number().int().min(1).max(400).optional(), height: z.string().trim().max(20).optional() }),
  ]);
  r.post('/api/leads/:id/convert', {
    preHandler: requirePermission('leads:write'),
    schema: {
      tags: ['leads'], params: Id, body: Convert,
      response: { 201: z.object({ patientId: z.uuid(), subjectType: z.enum(['rental', 'sale', 'sleep_study']), subjectId: z.uuid() }), 400: ErrorBody, 404: ErrorBody, 409: ErrorBody, 503: ErrorBody },
    },
  }, async (req, reply) => {
    const b = req.body;
    const lead = (await getLead(req.params.id, req.user!)).l;
    if (lead.status === 'converted') throw new HttpError(409, 'already_converted', 'This lead is already converted');
    const endDate = b.type === 'rental' ? b.endDate ?? addTenure(b.startDate, b.tenure) : '';
    if (b.type === 'rental' && endDate < b.startDate) throw new HttpError(400, 'bad_dates', 'End date is before start date');
    if (b.type === 'rental' && b.deposit > 0 && !b.bank) throw new HttpError(400, 'bank_required', 'Bank details are needed to refund the deposit later');
    const bankEnc = b.type === 'rental' && b.bank ? { bankDetailsEnc: encrypt(b.bank), bankAccountLast4: b.bank.accountNumber.slice(-4) } : {}; // never logged or audited
    const doctorId = b.doctorId ?? lead.sourceDoctorId ?? undefined;
    const phone = b.phone ?? lead.phone;
    const out = await db.transaction(async (tx) => {
      let [p] = await tx.select().from(patients).where(and(eq(patients.phone, phone), eq(patients.branch, lead.branch), isNull(patients.deletedAt)));
      if (!p) [p] = await tx.insert(patients).values({ name: b.name ?? lead.name, phone, area: lead.area, branch: lead.branch, createdBy: req.user!.id }).returning();
      const base = { leadId: lead.id, patientId: p.id, branch: lead.branch, doctorId, remarks: b.remarks };
      let subjectId: string;
      if (b.type === 'rental') [{ id: subjectId }] = await tx.insert(rentals).values({ ...base, ...bankEnc, startDate: b.startDate, endDate, tenure: b.tenure, monthlyRent: b.monthlyRent, deposit: b.deposit, accessories: b.accessories, machine: b.machine, serialNo: b.serialNo }).returning({ id: rentals.id });
      else if (b.type === 'sale') [{ id: subjectId }] = await tx.insert(sales).values({ ...base, soldOn: b.soldOn, machinePrice: b.machinePrice, consumables: b.consumables, machine: b.machine, serialNo: b.serialNo, nextServiceOn: addMonths(b.soldOn, 6) }).returning({ id: sales.id });
      else [{ id: subjectId }] = await tx.insert(sleepStudies).values({ ...base, scheduledAt: b.scheduledAt ? new Date(b.scheduledAt) : undefined, doneOn: b.doneOn, price: b.price, equipment: b.equipment, age: b.age, weightKg: b.weightKg, height: b.height }).returning({ id: sleepStudies.id });
      await tx.update(leads).set({ status: 'converted', convertedAt: new Date(), patientId: p.id }).where(eq(leads.id, lead.id));
      await tx.insert(leadEvents).values({ leadId: lead.id, type: 'status_change', body: `${lead.status} → converted (${b.type})`, by: req.user!.id });
      return { patientId: p.id, subjectType: b.type, subjectId };
    });
    await audit(req.user!.id, 'create', b.type, out.subjectId, { fromLead: lead.id });
    await regenerate('lead', lead.id); // cancels the follow-up task
    await regenerate(b.type, out.subjectId);
    return reply.code(201).send(out);
  });
}
