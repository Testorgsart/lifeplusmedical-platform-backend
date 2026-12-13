import { and, desc, eq, gt, inArray, lt, lte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission } from '../auth/session.js';
import { db, schema } from '../db/index.js';
import { andAll, audit, BranchEnum, DateStr, ErrorBody, HttpError, Id, inBranch, notFound, requireAny, todayIST } from '../lib.js';
import { addDays, completeService, dailyPass, extendRental } from '../tasks.js';

const { tasks, reminderRules, messageTemplates, users, leads, leadEvents, leadDetails, patients, rentals, sales, sleepStudies } = schema;
const OUTCOMES = ['follow_up_completed', 'payment_received', 'wants_return', 'extended'] as const;
const SUBJECTS = ['lead', 'rental', 'sale', 'sleep_study'] as const;
const eff = sql<string>`coalesce(${tasks.snoozedUntil}, ${tasks.dueOn})`;

/** name, phone, lead link and template variables for a batch of subjects. */
async function subjectInfo(items: { subjectType: string; subjectId: string }[]) {
  type Rental = { machine: string | null; startDate: string; endDate: string; amount: number; tenure: string };
  const out = new Map<string, { name: string; phone: string; leadId: string | null; vars: Record<string, string>; rental?: Rental }>();
  const ids = (t: string) => items.filter((i) => i.subjectType === t).map((i) => i.subjectId);
  if (ids('lead').length) for (const l of await db.select().from(leads).where(inArray(leads.id, ids('lead'))))
    out.set(`lead:${l.id}`, { name: l.name, phone: l.phone, leadId: l.id, vars: { area: l.area ?? '', machine: l.device ?? '' } });
  if (ids('lead').length) for (const d of await db.select().from(leadDetails).where(inArray(leadDetails.leadId, ids('lead')))) {
    const o = out.get(`lead:${d.leadId}`); if (o) o.vars = { ...o.vars, machine: d.machineDescription || o.vars.machine, price: d.price != null ? String(d.price) : '' };
  }
  const viaPatient = [['rental', rentals], ['sale', sales], ['sleep_study', sleepStudies]] as const;
  for (const [type, table] of viaPatient) {
    if (!ids(type).length) continue;
    const rows = await db.select({ x: table, name: patients.name, phone: patients.phone }).from(table).innerJoin(patients, eq(patients.id, table.patientId)).where(inArray(table.id, ids(type)));
    for (const { x, name, phone } of rows) {
      const vars: Record<string, string> = {};
      if ('endDate' in x) { vars.start_date = x.startDate; vars.end_date = x.endDate; vars.monthly_rent = String(x.monthlyRent); vars.deposit = String(x.deposit); }
      if ('soldOn' in x) { vars.sold_on = x.soldOn; vars.machine_price = String(x.machinePrice); }
      if ('doneOn' in x) vars.done_on = x.doneOn ?? '';
      const rental = 'endDate' in x ? { machine: x.machine, startDate: x.startDate, endDate: x.endDate, amount: x.monthlyRent, tenure: x.tenure } : undefined;
      if ('machine' in x && x.machine) vars.machine = x.machine;
      out.set(`${type}:${x.id}`, { name, phone, leadId: x.leadId, vars, rental });
    }
  }
  return out;
}

const TaskOut = z.object({
  id: z.uuid(), title: z.string(), dueOn: z.string(), effectiveDue: z.string(), status: z.string(), branch: BranchEnum,
  subjectType: z.string(), subjectId: z.uuid(), leadId: z.uuid().nullable(), name: z.string().nullable(), phone: z.string().nullable(),
  assignedTo: z.uuid().nullable(), assignedToName: z.string().nullable(), templateCode: z.string().nullable(), note: z.string().nullable(),
  ruleCode: z.string().nullable(), outcome: z.enum(OUTCOMES).nullable(),
  rental: z.object({ machine: z.string().nullable(), startDate: z.string(), endDate: z.string(), amount: z.number(), tenure: z.string() }).nullable(), // rental tasks: what the follow-up call needs
});

export default function taskRoutes(app: FastifyInstance) {
  const r = app.withTypeProvider<ZodTypeProvider>();
  const read = requirePermission('tasks:read');
  const write = requirePermission('tasks:write');

  const sel = () => db.select({ t: tasks, eff, templateCode: reminderRules.templateCode, ruleCode: reminderRules.code, assigneeName: users.name }).from(tasks)
    .leftJoin(reminderRules, eq(reminderRules.id, tasks.ruleId)).leftJoin(users, eq(users.id, tasks.assignedTo));
  async function shape(rows: Awaited<ReturnType<typeof sel>>) {
    const info = await subjectInfo(rows.map((x) => x.t));
    return rows.map(({ t, eff: e, templateCode, ruleCode, assigneeName }) => {
      const s = info.get(`${t.subjectType}:${t.subjectId}`);
      return { id: t.id, title: t.title, dueOn: t.dueOn, effectiveDue: e, status: t.status, branch: t.branch, subjectType: t.subjectType, subjectId: t.subjectId,
        leadId: s?.leadId ?? null, name: s?.name ?? null, phone: s?.phone ?? null, assignedTo: t.assignedTo, assignedToName: assigneeName, templateCode, note: t.note,
        ruleCode, outcome: t.outcome as (typeof OUTCOMES)[number] | null, rental: s?.rental ?? null };
    });
  }

  r.get('/api/tasks', {
    preHandler: read,
    schema: { tags: ['tasks'], querystring: z.object({ bucket: z.enum(['overdue', 'today', 'upcoming', 'all', 'done']).default('today'), mine: z.enum(['true', 'false']).default('false'), branch: BranchEnum.optional() }),
      response: { 200: z.object({ items: z.array(TaskOut) }) } },
  }, async (req) => {
    const today = todayIST();
    const live = inArray(tasks.status, ['open', 'snoozed']);
    const when = { overdue: and(live, lt(eff, today)), today: and(live, eq(eff, today)), upcoming: and(live, gt(eff, today), lte(eff, addDays(today, 7))), all: live, done: eq(tasks.status, 'done') }[req.query.bucket];
    const rows = await sel().where(andAll(when, inBranch(tasks.branch, req.user!), req.query.branch && !req.user!.branch ? eq(tasks.branch, req.query.branch) : undefined,
      req.query.mine === 'true' ? eq(tasks.assignedTo, req.user!.id) : undefined))
      .orderBy(req.query.bucket === 'done' ? desc(tasks.doneAt) : eff).limit(300);
    return { items: await shape(rows) };
  });

  async function openTask(id: string, user: Parameters<typeof inBranch>[1]) {
    const [t] = await db.select().from(tasks).where(andAll(eq(tasks.id, id), inBranch(tasks.branch, user)));
    if (!t) throw notFound();
    if (!['open', 'snoozed'].includes(t.status)) throw new HttpError(409, 'not_open', 'Task is already closed');
    return t;
  }
  const one = async (id: string) => (await shape(await sel().where(eq(tasks.id, id))))[0];
  const common = { tags: ['tasks'], params: Id };

  r.post('/api/tasks/:id/done', { preHandler: write, schema: { ...common, body: z.object({ note: z.string().max(500).optional(), outcome: z.enum(OUTCOMES).optional() }), response: { 200: TaskOut, 404: ErrorBody, 409: ErrorBody } } }, async (req) => {
    const t = await openTask(req.params.id, req.user!);
    const outcome = req.body.outcome ?? (t.subjectType === 'rental' ? 'follow_up_completed' : null);
    await db.update(tasks).set({ status: 'done', doneBy: req.user!.id, doneAt: new Date(), note: req.body.note, outcome }).where(eq(tasks.id, t.id));
    if (t.subjectType === 'lead') await db.insert(leadEvents).values({ leadId: t.subjectId, type: 'task_done', body: [t.title, req.body.note].filter(Boolean).join(': '), by: req.user!.id });
    // Payment received / extended: the rental runs one more tenure, so the next round of follow-ups is planned.
    if (t.subjectType === 'rental' && (outcome === 'payment_received' || outcome === 'extended')) await extendRental(t.subjectId);
    if (t.subjectType === 'sale' && t.ruleId) {
      const [rule] = await db.select({ code: reminderRules.code }).from(reminderRules).where(eq(reminderRules.id, t.ruleId));
      if (rule?.code === 'SALE_SERVICE_DUE') await completeService(t.subjectId, todayIST(), req.user!.id);
    }
    await audit(req.user!.id, 'update', 'task', t.id, { done: true, outcome });
    return one(t.id);
  });
  r.post('/api/tasks/:id/snooze', { preHandler: write, schema: { ...common, body: z.object({ until: DateStr }), response: { 200: TaskOut, 404: ErrorBody, 409: ErrorBody } } }, async (req) => {
    const t = await openTask(req.params.id, req.user!);
    if (req.body.until <= todayIST()) throw new HttpError(400, 'bad_date', 'Pick a future date');
    await db.update(tasks).set({ status: 'snoozed', snoozedUntil: req.body.until }).where(eq(tasks.id, t.id));
    await audit(req.user!.id, 'update', 'task', t.id, { snoozedUntil: req.body.until });
    return one(t.id);
  });
  r.post('/api/tasks/:id/cancel', { preHandler: write, schema: { ...common, body: z.object({ reason: z.string().min(1).max(500) }), response: { 200: TaskOut, 404: ErrorBody, 409: ErrorBody } } }, async (req) => {
    const t = await openTask(req.params.id, req.user!);
    await db.update(tasks).set({ status: 'cancelled', note: req.body.reason }).where(eq(tasks.id, t.id));
    await audit(req.user!.id, 'update', 'task', t.id, { cancelled: req.body.reason });
    return one(t.id);
  });

  // ---- WhatsApp prepared message (click-to-chat; staff press send themselves) ----
  r.post('/api/messages/prepare', {
    preHandler: requireAny('leads:read', 'customers:read', 'tasks:read'),
    schema: {
      tags: ['messages'], body: z.object({ template: z.string(), subjectType: z.enum(SUBJECTS), subjectId: z.uuid() }),
      response: { 200: z.object({ text: z.string(), url: z.string(), phone: z.string() }), 404: ErrorBody },
    },
  }, async (req) => {
    const { template, subjectType, subjectId } = req.body;
    const [tpl] = await db.select().from(messageTemplates).where(and(eq(messageTemplates.code, template), eq(messageTemplates.active, true)));
    if (!tpl) throw notFound();
    // branch check goes through the subject's own table
    const table = { lead: leads, rental: rentals, sale: sales, sleep_study: sleepStudies }[subjectType];
    const [own] = await db.select({ id: table.id }).from(table).where(andAll(eq(table.id, subjectId), inBranch(table.branch, req.user!)));
    if (!own) throw notFound();
    const s = (await subjectInfo([{ subjectType, subjectId }])).get(`${subjectType}:${subjectId}`);
    if (!s) throw notFound();
    const vars: Record<string, string> = { name: s.name, patient_name: s.name, ...s.vars };
    const text = tpl.body.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? '');
    if (s.leadId) await db.insert(leadEvents).values({ leadId: s.leadId, type: 'message_prepared', body: template, by: req.user!.id });
    return { text, phone: s.phone, url: `https://wa.me/91${s.phone}?text=${encodeURIComponent(text)}` };
  });

  // ---- admin: reminder rules and message templates ----
  const Schedule = z.object({ days: z.array(z.number().int()).optional(), months: z.array(z.number().int()).optional(), every: z.number().int().positive().optional(), from: z.number().int().optional(), until: z.string().optional() });
  const RuleOut = z.object({ id: z.uuid(), code: z.string(), journey: z.string(), title: z.string(), subjectType: z.string(), anchor: z.string(), schedule: Schedule, condition: z.unknown(), assignee: z.string(), templateCode: z.string().nullable(), active: z.boolean() });
  const toRule = (x: typeof reminderRules.$inferSelect) => ({ id: x.id, code: x.code, journey: x.journey, title: x.title, subjectType: x.subjectType, anchor: x.anchor, schedule: x.schedule as z.infer<typeof Schedule>, condition: x.condition, assignee: x.assignee, templateCode: x.templateCode, active: x.active });
  r.get('/api/admin/reminder-rules', { preHandler: requirePermission('admin:reminder_rules'), schema: { tags: ['admin'], response: { 200: z.object({ items: z.array(RuleOut) }) } } },
    async () => ({ items: (await db.select().from(reminderRules).orderBy(reminderRules.journey, reminderRules.code)).map(toRule) }));
  r.patch('/api/admin/reminder-rules/:id', {
    preHandler: requirePermission('admin:reminder_rules'),
    schema: { tags: ['admin'], params: Id, body: z.object({ active: z.boolean().optional(), schedule: Schedule.optional(), title: z.string().min(1).optional(), templateCode: z.string().nullable().optional() }), response: { 200: RuleOut, 404: ErrorBody } },
  }, async (req) => {
    const [x] = await db.update(reminderRules).set(req.body).where(eq(reminderRules.id, req.params.id)).returning();
    if (!x) throw notFound();
    await audit(req.user!.id, 'update', 'reminder_rule', x.id, req.body);
    void dailyPass().catch((e) => req.log.error(e)); // apply the change to existing records in the background
    return toRule(x);
  });

  const TemplateOut = z.object({ id: z.uuid(), code: z.string(), title: z.string(), body: z.string(), active: z.boolean() });
  r.get('/api/admin/message-templates', { preHandler: requirePermission('admin:templates'), schema: { tags: ['admin'], response: { 200: z.object({ items: z.array(TemplateOut) }) } } },
    async () => ({ items: (await db.select().from(messageTemplates).orderBy(messageTemplates.code)).map((t) => ({ id: t.id, code: t.code, title: t.title, body: t.body, active: t.active })) }));
  r.patch('/api/admin/message-templates/:id', {
    preHandler: requirePermission('admin:templates'),
    schema: { tags: ['admin'], params: Id, body: z.object({ title: z.string().min(1).optional(), body: z.string().min(1).optional(), active: z.boolean().optional() }), response: { 200: TemplateOut, 404: ErrorBody } },
  }, async (req) => {
    const [t] = await db.update(messageTemplates).set(req.body).where(eq(messageTemplates.id, req.params.id)).returning();
    if (!t) throw notFound();
    await audit(req.user!.id, 'update', 'message_template', t.id, req.body);
    return { id: t.id, code: t.code, title: t.title, body: t.body, active: t.active };
  });
}
