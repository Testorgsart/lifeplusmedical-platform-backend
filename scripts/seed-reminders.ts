// Seeds reminder rules (docs/reminders-spec.md) and draft message templates (wording is OPEN Q9). Idempotent; never overwrites admin edits.
import { db, schema, sql } from '../src/db/index.js';

const OPEN = ['new', 'contacted', 'follow_up', 'quoted', 'scheduled'];
const rules = [
  { code: 'LEAD_FOLLOW_UP', journey: 'lead', subjectType: 'lead', anchor: 'nextFollowUpOn', schedule: { days: [0] }, condition: { status: OPEN }, assignee: 'lead_owner', templateCode: 'follow_up', title: 'Follow up with {patient_name}' },
  { code: 'RENTAL_END_CHECK', journey: 'rental', subjectType: 'rental', anchor: 'endDate', schedule: { days: [-3, -2, -1] }, condition: { status: ['active'] }, assignee: 'lead_owner', templateCode: 'rental_end_reminder', title: 'Rental ending soon: {patient_name}' },
  { code: 'RENTAL_REPORT', journey: 'rental', subjectType: 'rental', anchor: 'startDate', schedule: { days: [1, 2, 3], every: 15, from: 15, until: 'endDate' }, condition: { status: ['active'] }, assignee: 'lead_owner', templateCode: 'report_sent', title: 'Send report (day {day}) to {patient_name}' },
  { code: 'SLEEP_STUDY_CALL_1', journey: 'sleep_study', subjectType: 'sleep_study', anchor: 'doneOn', schedule: { days: [1] }, condition: null, assignee: 'lead_owner', templateCode: 'follow_up', title: 'Sleep study call 1: {patient_name}' },
  { code: 'SLEEP_STUDY_CALL_2', journey: 'sleep_study', subjectType: 'sleep_study', anchor: 'doneOn', schedule: { days: [2] }, condition: null, assignee: 'lead_owner', templateCode: 'follow_up', title: 'Sleep study call 2: {patient_name}' },
  // Every 6 months: nextServiceOn = sold_on + 6 months, then last service + 6 months (set when the service is marked done).
  { code: 'SALE_SERVICE_DUE', journey: 'sale', subjectType: 'sale', anchor: 'nextServiceOn', schedule: { days: [0] }, condition: null, assignee: 'lead_owner', templateCode: 'service_due', title: 'Service due: {patient_name}' },
  // Backlog (reminders-spec): off until the POC confirms.
  { code: 'RENTAL_CALL_1', journey: 'rental', subjectType: 'rental', anchor: 'startDate', schedule: { days: [1] }, condition: { status: ['active'] }, assignee: 'lead_owner', templateCode: 'follow_up', title: 'Call {patient_name} (rental day 1)', active: false },
  { code: 'SALE_CALL_1', journey: 'sale', subjectType: 'sale', anchor: 'soldOn', schedule: { days: [1] }, condition: null, assignee: 'lead_owner', templateCode: 'follow_up', title: 'Call {patient_name} (sale day 1)', active: false },
  { code: 'SALE_REPORT', journey: 'sale', subjectType: 'sale', anchor: 'soldOn', schedule: { days: [1, 2, 3, 15, 30, 45] }, condition: null, assignee: 'lead_owner', templateCode: 'report_sent', title: 'Send report (day {day}) to {patient_name}', active: false },
  { code: 'SLEEP_STUDY_RECEIPT', journey: 'sleep_study', subjectType: 'sleep_study', anchor: 'doneOn', schedule: { days: [1] }, condition: null, assignee: 'lead_owner', templateCode: 'payment_receipt', title: 'Send receipt to {patient_name}', active: false },
  { code: 'RENT_DUE', journey: 'rental', subjectType: 'rental', anchor: 'startDate', schedule: { months: [1, 2, 3, 4, 5, 6] }, condition: { status: ['active'] }, assignee: 'lead_owner', templateCode: 'follow_up', title: 'Rent due: {patient_name}', active: false },
];
const templates = [
  ['follow_up', 'Follow-up', 'Hello {name}, this is Life Plus Medical. Just checking in about your enquiry. Please let us know a good time to talk.'],
  ['rental_end_reminder', 'Rental ending', 'Hello {name}, your CPAP rental ends on {end_date}. Please tell us if you would like to extend or return the machine.'],
  ['report_sent', 'Report sent', 'Hello {name}, we have shared your sleep therapy report. Please call us if you have any questions.'],
  ['service_due', 'Service due', 'Hello {name}, your free machine service is due. Please let us know when we can arrange it.'],
  ['payment_receipt', 'Payment receipt', 'Hello {name}, thank you. We have received your payment. Your receipt is attached.'],
  ['refund_update', 'Refund update', 'Hello {name}, here is an update on your deposit refund. Please call us for details.'],
  ['sleep_study_receipt', 'Sleep study receipt', 'Hello {name}, thank you for your sleep study. Your receipt is attached.'],
  ['welcome', 'Welcome', 'Welcome to Life Plus Medical, {name}. We are here to help with your therapy. Call us any time.'],
  ['quotation', 'Quotation', 'Hello {name}, as discussed, the quotation for {machine} is Rs {price}. Please reply if you have any questions.'],
] as const;

for (const r of rules) await db.insert(schema.reminderRules).values({ active: true, ...r }).onConflictDoNothing();
for (const [code, title, body] of templates) await db.insert(schema.messageTemplates).values({ code, title, body }).onConflictDoNothing();
console.log(`${rules.length} reminder rules, ${templates.length} message templates ensured`);
await sql.end();
