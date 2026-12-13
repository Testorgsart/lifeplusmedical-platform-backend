// Task generation engine: docs/reminders-spec.md. Rules are data (reminder_rules); this expands them into `tasks` rows.
// Idempotent: unique(rule_id, subject_type, subject_id, due_on) + cancel-what-no-longer-applies.
import { and, eq, gte, inArray, notInArray } from 'drizzle-orm';
import { db, schema } from './db/index.js';
import { todayIST } from './lib.js';

const { tasks, reminderRules, leads, rentals, sales, sleepStudies, patients, users, roles, userRoles } = schema;
export const TENURES = ['15_days', '1_month'] as const;
export type Tenure = (typeof TENURES)[number];

export type SubjectType = 'lead' | 'rental' | 'sale' | 'sleep_study';
export const OPEN_LEAD_STATUSES = ['new', 'contacted', 'follow_up', 'quoted', 'scheduled'];

type Schedule = { days?: number[]; months?: number[]; every?: number; from?: number; until?: string };
type Subject = { branch: 'udupi' | 'mangalore' | 'shimoga'; owner: string | null; name: string; row: Record<string, unknown> };

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const parse = (s: string) => new Date(`${s}T00:00:00Z`);
export const addDays = (s: string, n: number) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
export function addMonths(s: string, n: number) { // month ends clamp: 31 Aug + 6m = 28/29 Feb
  const d = parse(s); const day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last)); return ymd(d);
}

/** End of one tenure starting on `from`: 15 days, or one calendar month. */
export const addTenure = (from: string, tenure: string) => (tenure === '15_days' ? addDays(from, 15) : addMonths(from, 1));

/** Expand a rule's schedule into [dueOn, dayOffset] pairs. */
export function expand(schedule: Schedule, anchor: string, row: Record<string, unknown>): [string, number][] {
  const out = new Map<string, number>();
  for (const d of schedule.days ?? []) out.set(addDays(anchor, d), d);
  for (const m of schedule.months ?? []) out.set(addMonths(anchor, m), m);
  if (schedule.every && schedule.from !== undefined && schedule.until) {
    const until = row[schedule.until] as string | null;
    if (until) for (let d = schedule.from; addDays(anchor, d) <= until; d += schedule.every) out.set(addDays(anchor, d), d);
  }
  return [...out];
}

async function load(type: SubjectType, id: string): Promise<Subject | null> {
  if (type === 'lead') {
    const [l] = await db.select().from(leads).where(eq(leads.id, id));
    return l && !l.deletedAt ? { branch: l.branch, owner: l.assignedTo, name: l.name, row: l } : null;
  }
  const table = { rental: rentals, sale: sales, sleep_study: sleepStudies }[type];
  const [x] = await db.select({ x: table, name: patients.name, owner: leads.assignedTo }).from(table)
    .innerJoin(patients, eq(patients.id, table.patientId)).leftJoin(leads, eq(leads.id, table.leadId)).where(eq(table.id, id));
  return x ? { branch: x.x.branch, owner: x.owner, name: x.name, row: x.x } : null;
}

async function roleUser(roleName: string, branch: string): Promise<string | null> {
  const rows = await db.select({ id: users.id, b: users.branch }).from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id)).innerJoin(roles, eq(roles.id, userRoles.roleId))
    .where(and(eq(roles.name, roleName), eq(users.active, true)));
  return (rows.find((r) => r.b === branch) ?? rows.find((r) => r.b === null))?.id ?? null;
}

/** Make the subject's open tasks match its rules. Past dates are never back-filled. */
export async function regenerate(type: SubjectType, id: string) {
  const today = todayIST();
  const rules = await db.select().from(reminderRules).where(and(eq(reminderRules.subjectType, type), eq(reminderRules.active, true)));
  const s = await load(type, id);
  const cancel = (ruleId: string, keep: string[]) => db.update(tasks).set({ status: 'cancelled' }).where(and(
    eq(tasks.ruleId, ruleId), eq(tasks.subjectType, type), eq(tasks.subjectId, id), inArray(tasks.status, ['open', 'snoozed']),
    gte(tasks.dueOn, today), keep.length ? notInArray(tasks.dueOn, keep) : undefined));
  for (const rule of rules) {
    const anchor = s?.row[rule.anchor] as string | undefined;
    const cond = (rule.condition ?? {}) as { status?: string[] };
    const status = s?.row.status as string | undefined;
    if (!s || !anchor || (cond.status && (!status || !cond.status.includes(status)))) { await cancel(rule.id, []); continue; }
    const dates = expand(rule.schedule as Schedule, anchor, s.row).filter(([d]) => d >= today);
    const assignedTo = rule.assignee.startsWith('role:') ? await roleUser(rule.assignee.slice(5), s.branch) : s.owner;
    if (dates.length) {
      await db.insert(tasks).values(dates.map(([dueOn, day]) => ({
        ruleId: rule.id, subjectType: type, subjectId: id, branch: s.branch, assignedTo, dueOn,
        title: rule.title.replace('{day}', String(day)).replace('{patient_name}', s.name),
      }))).onConflictDoNothing();
    }
    await cancel(rule.id, dates.map(([d]) => d));
  }
}

/** Safety net: regenerate everything. Idempotent, so running twice is harmless. */
export async function dailyPass() {
  for (const [type, table] of [['lead', leads], ['rental', rentals], ['sale', sales], ['sleep_study', sleepStudies]] as const) {
    const ids = await db.select({ id: table.id }).from(table);
    for (const { id } of ids) await regenerate(type, id);
  }
}

/** 06:00 IST once a day, plus once at startup (picks up rules switched on while the API was down). */
export function startDailyPass(log: { error: (e: unknown) => void }) {
  let lastRun = '';
  const run = () => dailyPass().catch((e) => log.error(e));
  void run();
  setInterval(() => {
    const now = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false });
    const [date, time] = [todayIST(), now.slice(-8)];
    if (time >= '06:00:00' && lastRun !== date) { lastRun = date; void run(); }
  }, 60_000).unref();
}

/** Rental continues for one more tenure (payment received / extended): moves the end date and re-plans the follow-up tasks. */
export async function extendRental(id: string) {
  const [r] = await db.select().from(rentals).where(eq(rentals.id, id));
  if (!r || r.status !== 'active') return null;
  const endDate = addTenure(r.endDate, r.tenure);
  await db.update(rentals).set({ endDate }).where(eq(rentals.id, id));
  await regenerate('rental', id);
  return endDate;
}

/** Service done for a sale: next one is 6 months later; open service tasks are closed. */
export async function completeService(saleId: string, doneOn: string, userId: string) {
  await db.update(sales).set({ lastServiceOn: doneOn, nextServiceOn: addMonths(doneOn, 6) }).where(eq(sales.id, saleId));
  const rules = await db.select({ id: reminderRules.id }).from(reminderRules).where(eq(reminderRules.code, 'SALE_SERVICE_DUE'));
  if (rules.length) await db.update(tasks).set({ status: 'done', doneBy: userId, doneAt: new Date(), outcome: 'follow_up_completed' })
    .where(and(eq(tasks.subjectType, 'sale'), eq(tasks.subjectId, saleId), eq(tasks.ruleId, rules[0].id), inArray(tasks.status, ['open', 'snoozed'])));
  await regenerate('sale', saleId);
}
