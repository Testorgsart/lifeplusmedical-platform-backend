// End-to-end check against a running API with the dev seed (pnpm db:seed, seed-reminders, reseed-users).
// Run: pnpm exec tsx scripts/smoke.ts   (API_URL defaults to http://localhost:3000). Exits non-zero on the first failure.
import assert from 'node:assert/strict';

const URL = process.env.API_URL ?? 'http://localhost:3000';
const PW = process.env.TEST_PASSWORD ?? 'Test@123';

async function session(username: string, password: string) {
  const res = await fetch(`${URL}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  assert.equal(res.status, 200, `login ${username}`);
  const cookie = res.headers.get('set-cookie')!.split(';')[0];
  const api = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${URL}${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    return { status: r.status, json: text && !r.headers.get('content-type')?.startsWith('text/csv') ? JSON.parse(text) : null, text };
  };
  api.upload = async (path: string, bytes: Buffer, mime: string) => {
    const r = await fetch(`${URL}${path}`, { method: 'PUT', headers: { cookie, 'content-type': mime }, body: bytes });
    const text = await r.text();
    return { status: r.status, json: text ? JSON.parse(text) : null };
  };
  api.download = async (path: string) => { const r = await fetch(`${URL}${path}`, { headers: { cookie } }); return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()) }; };
  return api;
}
const ok = (label: string) => console.log(`ok  ${label}`);
const day = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

const priya = await session('priya.udupi', PW);
const ravi = await session('ravi.mangalore', PW);
const admin = await session(process.env.ADMIN_USERNAME ?? 'admin', process.env.ADMIN_PASSWORD ?? 'Admin@123');
const phone = `9${String(Date.now()).slice(-9)}`;
const bank = { accountName: 'Smoke Patient', accountNumber: '123456789012', ifsc: 'HDFC0001234', bankName: 'Test Bank' };

// enquiry -> lead
let r = await priya('POST', '/api/doctors', { name: 'Dr Smoke Test', designation: 'Pulmonologist' });
assert.equal(r.status, 201); const doctorId = r.json.id; ok('create doctor');
r = await priya('GET', `/api/leads/check-phone?phone=${phone}`); assert.equal(r.json.items.length, 0); ok('check-phone empty');
r = await priya('POST', '/api/leads', { phone, name: 'Smoke Patient', type: 'rental', source: 'doctor', sourceDoctorId: doctorId, nextFollowUpOn: day(2) });
assert.equal(r.status, 201); assert.equal(r.json.branch, 'udupi'); const lead = r.json; ok('create lead (branch taken from user)');
r = await priya('POST', '/api/leads', { phone, name: 'No Doctor', type: 'rental', source: 'doctor' }); assert.equal(r.status, 400); ok('doctor source requires a doctor');
r = await priya('GET', `/api/leads/check-phone?phone=${phone}`); assert.equal(r.json.items.length, 1); ok('check-phone finds the open lead');

// branch isolation
r = await ravi('GET', `/api/leads/${lead.id}`); assert.equal(r.status, 404); ok('other branch: lead by id is 404');
r = await ravi('GET', `/api/leads?q=${phone}`); assert.equal(r.json.total, 0); ok('other branch: lead not listed');
r = await ravi('PATCH', `/api/leads/${lead.id}`, { status: 'contacted' }); assert.equal(r.status, 404); ok('other branch: cannot edit');

// permissions
r = await priya('PATCH', `/api/leads/${lead.id}`, { assignedTo: null }); assert.equal(r.status, 403); ok('assign needs leads:assign');
r = await priya('GET', '/api/admin/users'); assert.equal(r.status, 403); ok('admin endpoints forbidden');

// follow-up task from lead
r = await priya('GET', `/api/leads/${lead.id}`); assert.ok(r.json.tasks.some((t: { title: string }) => t.title.startsWith('Follow up'))); ok('follow-up task generated');
r = await priya('PATCH', `/api/leads/${lead.id}`, { nextFollowUpOn: day(4), status: 'follow_up' }); assert.equal(r.status, 200);
r = await priya('GET', `/api/leads/${lead.id}`); assert.deepEqual(r.json.tasks.map((t: { dueOn: string }) => t.dueOn), [day(4)]); ok('moving follow-up date replaces the task');

// convert -> rental -> reminders
r = await priya('POST', `/api/leads/${lead.id}/convert`, { type: 'rental', startDate: day(0), endDate: day(31), monthlyRent: 1500, deposit: 5000, bank });
assert.equal(r.status, 201); const rental = r.json; ok('convert lead to rental');
r = await priya('POST', `/api/leads/${lead.id}/convert`, { type: 'sale', soldOn: day(0), machinePrice: 1 }); assert.equal(r.status, 409); ok('cannot convert twice');
r = await priya('GET', '/api/tasks?bucket=all'); const mine = r.json.items.filter((t: { subjectId: string }) => t.subjectId === rental.subjectId);
const titles = mine.map((t: { title: string }) => t.title);
assert.equal(mine.filter((t: { title: string }) => t.title.startsWith('Rental ending')).length, 3, 'three end-check tasks (3, 2, 1 days before)');
assert.ok(titles.some((t: string) => t.includes('day 15')), 'day-15 report'); assert.ok(titles.some((t: string) => t.includes('day 30')), 'day-30 report');
assert.ok(!r.json.items.some((t: { subjectId: string }) => t.subjectId === lead.id), 'follow-up cancelled on conversion'); ok('rental reminders generated, follow-up cancelled');

// extend then end early
r = await priya('PATCH', `/api/rentals/${rental.subjectId}`, { endDate: day(61) }); assert.equal(r.status, 200);
r = await priya('GET', '/api/tasks?bucket=all'); const extended = r.json.items.filter((t: { subjectId: string; title: string }) => t.subjectId === rental.subjectId && t.title.startsWith('Rental ending')).map((t: { dueOn: string }) => t.dueOn).sort();
assert.deepEqual(extended, [-3, -2, -1].map((n) => day(61 + n)).filter((d) => d >= day(0))); ok('extension moves the end-check tasks');
r = await priya('PATCH', `/api/rentals/${rental.subjectId}`, { status: 'ended' });
r = await priya('GET', '/api/tasks?bucket=all'); assert.ok(!r.json.items.some((t: { subjectId: string }) => t.subjectId === rental.subjectId)); ok('ending the rental cancels its tasks');

// task actions + message
r = await priya('PATCH', `/api/leads/${lead.id}`, {}); assert.equal(r.status, 409); ok('converted lead is locked');
r = await priya('POST', '/api/messages/prepare', { template: 'rental_end_reminder', subjectType: 'rental', subjectId: rental.subjectId });
assert.equal(r.status, 200); assert.ok(r.json.url.startsWith(`https://wa.me/91${phone}?text=`)); assert.ok(r.json.text.includes(day(61))); ok('WhatsApp message prepared');
r = await ravi('POST', '/api/messages/prepare', { template: 'follow_up', subjectType: 'rental', subjectId: rental.subjectId }); assert.equal(r.status, 404); ok('other branch cannot prepare messages');

// payments + commission
const pay = { kind: 'rent', amount: 1500, mode: 'cash', subjectId: rental.subjectId, period: day(0) };
r = await priya('POST', '/api/payments', { ...pay, period: undefined }); assert.equal(r.status, 400); ok('rent needs a period');
r = await priya('POST', '/api/payments', { ...pay, mode: 'upi' }); assert.equal(r.status, 400); ok('UPI needs a UTR');
r = await priya('POST', '/api/payments', pay); assert.equal(r.status, 201); assert.match(r.json.receiptNo, /^LP-\d{4}-\d{5}$/); const receipt = r.json.receiptNo; ok(`record rent payment (${receipt})`);
r = await priya('POST', '/api/payments', pay); assert.equal(r.status, 409); ok('same period rent cannot be recorded twice');
r = await priya('POST', '/api/payments', { ...pay, mode: 'upi', utr: '123456789012', period: day(40) }); assert.equal(r.status, 201); ok('UPI payment with UTR');
r = await ravi('POST', '/api/payments', { ...pay, period: day(70) }); assert.equal(r.status, 404); ok('other branch cannot pay against this rental');
r = await priya('GET', `/api/payments?subjectId=${rental.subjectId}`); assert.equal(r.json.total, 2); ok('payments list');
r = await priya('GET', '/api/commissions'); assert.equal(r.status, 403); ok('commission needs commission:read');
r = await admin('GET', '/api/commissions?status=due'); const com = r.json.items.find((c: { rentalId: string }) => c.rentalId === rental.subjectId);
assert.ok(com && com.amount === null); ok('one commission created on first rent payment');
r = await admin('POST', `/api/commissions/${com.id}/pay`, { amount: 500, mode: 'cash' }); assert.equal(r.status, 200); assert.equal(r.json.status, 'paid');
r = await admin('POST', `/api/commissions/${com.id}/pay`, { amount: 500, mode: 'cash' }); assert.equal(r.status, 409); ok('commission paid once');

// refunds
const refund = { subjectType: 'rental', subjectId: rental.subjectId, reason: 'Returned', returnedOn: day(0), deductions: [{ type: 'transport', amount: 1000 }], bank };
r = await priya('GET', '/api/refunds/candidates'); assert.ok(r.json.items.some((c: { subjectId: string }) => c.subjectId === rental.subjectId)); ok('refund candidates');
r = await priya('POST', '/api/refunds', { ...refund, deductions: [{ type: 'damage', amount: 9000 }] }); assert.equal(r.status, 400); ok('deductions cannot exceed deposit');
r = await priya('POST', '/api/refunds', refund); assert.equal(r.status, 201); assert.equal(r.json.refundAmount, 4000); assert.equal(r.json.bankAccountLast4, '9012');
assert.ok(!JSON.stringify(r.json).includes('123456789012')); const rf = r.json; ok('refund created, amount computed server-side, bank number masked');
r = await priya('POST', '/api/refunds', refund); assert.equal(r.status, 409); ok('one live refund per record');
r = await priya('GET', `/api/refunds/${rf.id}/bank-details`); assert.equal(r.status, 403); ok('bank details need refunds:approve');
r = await priya('POST', `/api/refunds/${rf.id}/approve`, {}); assert.equal(r.status, 403); ok('requester cannot approve');
r = await admin('POST', `/api/refunds/${rf.id}/paid`, { neftUtr: 'NEFT123456', refundedOn: day(0) }); assert.equal(r.status, 409); ok('cannot pay before approval');
r = await admin('GET', `/api/refunds/${rf.id}/bank-details`); assert.deepEqual(r.json, bank); ok('approver reads decrypted bank details');
r = await admin('POST', `/api/refunds/${rf.id}/approve`, {}); assert.equal(r.status, 200); assert.equal(r.json.status, 'approved');
r = await admin('POST', `/api/refunds/${rf.id}/paid`, { neftUtr: 'NEFT123456', refundedOn: day(0) }); assert.equal(r.status, 200); assert.equal(r.json.status, 'paid'); ok('approve then mark paid');
r = await admin('POST', `/api/refunds/${rf.id}/reject`, { reason: 'x' }); assert.equal(r.status, 409); ok('paid refund is final');
r = await admin('GET', '/api/admin/audit-log?action=view_sensitive'); assert.ok(r.json.items.some((a: { entityId: string }) => a.entityId === rf.id)); ok('bank-details view is audit-logged');

// ---- operations brief: tenure, documents, task outcomes, return, report, service reminders, dashboard ----
const newLead = async (type: string, n: number) => {
  const ph = `9${String(Date.now() + n).slice(-9)}`;
  const x = await priya('POST', '/api/leads', { phone: ph, name: `Smoke ${type} ${n}`, type, source: 'other', device: 'BMC O2' });
  assert.equal(x.status, 201); return { id: x.json.id as string, phone: ph };
};
// 15-day rental: end date comes from the tenure; bank details required with a deposit
let l2 = await newLead('rental', 1);
r = await priya('POST', `/api/leads/${l2.id}/convert`, { type: 'rental', startDate: day(-12), tenure: '15_days', monthlyRent: 3000, deposit: 3000 }); assert.equal(r.status, 400); assert.equal(r.json.error, 'bank_required'); ok('rental with a deposit needs bank details');
r = await priya('POST', `/api/leads/${l2.id}/convert`, { type: 'rental', startDate: day(-12), tenure: '15_days', monthlyRent: 3000, deposit: 3000, machine: 'BMC O2 SI', serialNo: 'S11BE711066', remarks: 'Trial', bank, accessories: [{ name: 'Leakport', amount: 1000 }, { name: 'Hospipe', amount: 1000 }] });
assert.equal(r.status, 201); const r2 = r.json.subjectId as string;
r = await priya('GET', `/api/rentals/${r2}`); assert.equal(r.json.endDate, day(3)); assert.equal(r.json.tenure, '15_days'); assert.equal(r.json.paymentStatus, 'unpaid'); assert.equal(r.json.bankOnFile, true);
assert.ok(!JSON.stringify(r.json).includes('123456789012')); ok('15-day tenure: end date computed, unpaid, bank on file (not exposed)');
assert.deepEqual(r.json.accessories, [{ name: 'Leakport', amount: 1000 }, { name: 'Hospipe', amount: 1000 }]);
r = await priya('POST', '/api/payments', { kind: 'accessories', amount: 2000, mode: 'upi', utr: '134015388924', subjectId: r2 }); assert.equal(r.status, 201); assert.equal(r.json.kind, 'accessories'); ok('rental accessory charges stored and payable');
// documents
const pdf = Buffer.from('%PDF-1.4 smoke');
const dq = (kind: string, name = 'agreement.pdf') => `/api/documents?subjectType=rental&subjectId=${r2}&kind=${kind}&filename=${name}`;
r = await priya.upload(dq('sales_form'), pdf, 'application/pdf'); assert.equal(r.status, 400); ok('wrong document kind for a rental is refused');
r = await priya.upload(dq('rental_agreement'), pdf, 'application/pdf'); assert.equal(r.status, 201); const doc = r.json;
r = await priya.upload(dq('rental_consent', 'consent.jpg'), Buffer.from('jpg'), 'image/jpeg'); assert.equal(r.status, 201);
r = await priya.upload(dq('rental_consent', 'x.exe'), Buffer.from('x'), 'application/x-msdownload'); assert.equal(r.status, 415); ok('only PDF and images are accepted');
r = await priya.upload(dq('rental_agreement', 'new.pdf'), Buffer.from('%PDF replaced'), 'application/pdf'); assert.equal(r.json.id, doc.id); ok('re-upload replaces the document');
r = await priya('GET', `/api/documents?subjectType=rental&subjectId=${r2}`); assert.equal(r.json.items.length, 2);
let f = await priya.download(`/api/documents/${doc.id}/file`); assert.equal(f.bytes.toString(), '%PDF replaced'); ok('documents list and download');
r = await ravi('GET', `/api/documents?subjectType=rental&subjectId=${r2}`); assert.equal(r.status, 404); f = await ravi.download(`/api/documents/${doc.id}/file`); assert.equal(f.status, 404); ok('other branch cannot see documents');
r = await priya('GET', '/api/rentals?status=active'); assert.deepEqual(r.json.items.find((x: { id: string }) => x.id === r2).documents.sort(), ['rental_agreement', 'rental_consent']); ok('rental list shows uploaded documents');
// payment cover follows the tenure
r = await priya('POST', '/api/payments', { kind: 'rent', amount: 3000, mode: 'cash', subjectId: r2, period: day(-12) }); assert.equal(r.status, 201);
r = await priya('POST', '/api/payments', { kind: 'rent', amount: 3000, mode: 'cash', subjectId: r2, period: day(3) }); assert.equal(r.status, 201);
r = await priya('GET', `/api/rentals/${r2}`); assert.equal(r.json.paymentStatus, 'paid'); assert.equal(r.json.nextPaymentDue, day(18)); ok('two 15-day payments in one month are allowed; next due moves 15 days on');
r = await priya('GET', '/api/rentals?paymentDue=true'); assert.ok(!r.json.items.some((x: { id: string }) => x.id === r2)); ok('paid rental is not in the payment-due filter');
// task outcome extends the rental
r = await priya('GET', '/api/tasks?bucket=all'); let t2 = r.json.items.filter((t: { subjectId: string; ruleCode: string }) => t.subjectId === r2 && t.ruleCode === 'RENTAL_END_CHECK');
assert.deepEqual(t2.map((t: { dueOn: string }) => t.dueOn).sort(), [day(0), day(1), day(2)]); assert.ok(t2[0].rental.amount === 3000 && t2[0].ruleCode === 'RENTAL_END_CHECK'); ok('rental expiry tasks carry the call details');
const first = t2.find((t: { dueOn: string }) => t.dueOn === day(0));
r = await priya('POST', `/api/tasks/${first.id}/done`, { outcome: 'payment_received' }); assert.equal(r.status, 200); assert.equal(r.json.outcome, 'payment_received');
r = await priya('GET', `/api/rentals/${r2}`); assert.equal(r.json.endDate, day(18)); ok('"payment received" extends the rental by one tenure');
r = await priya('GET', '/api/tasks?bucket=all'); assert.deepEqual(r.json.items.filter((t: { subjectId: string; ruleCode: string }) => t.subjectId === r2 && t.ruleCode === 'RENTAL_END_CHECK').map((t: { dueOn: string }) => t.dueOn).sort(), [day(15), day(16), day(17)]); ok('next round of expiry tasks planned');
// return
const ret = { machineCondition: 'damaged', returnedOn: day(0), remarks: 'Mask damaged' };
r = await priya('POST', `/api/rentals/${r2}/return`, { ...ret, refundAmount: 3500 }); assert.equal(r.status, 400); ok('refund cannot exceed the deposit');
r = await priya('POST', `/api/rentals/${r2}/return`, { ...ret, refundAmount: 2500, refundStatus: 'processed', neftUtr: 'UTR123456', refundedOn: day(0) }); assert.equal(r.status, 403); ok('only an approver can mark a refund processed');
r = await ravi('POST', `/api/rentals/${r2}/return`, ret); assert.equal(r.status, 404); ok('other branch cannot return it');
r = await priya('POST', `/api/rentals/${r2}/return`, { ...ret, refundAmount: 2500 }); assert.equal(r.status, 201); assert.ok(r.json.refundId); assert.equal(r.json.refundAmount, 2500); ok('return: custom refund amount, refund request raised from stored bank details');
r = await priya('POST', `/api/rentals/${r2}/return`, ret); assert.equal(r.status, 409); ok('cannot return twice');
r = await priya('GET', `/api/rentals/${r2}`); assert.equal(r.json.status, 'returned'); assert.equal(r.json.startDate, day(-12)); assert.equal(r.json.machine, 'BMC O2 SI'); assert.equal(r.json.deposit, 3000); ok('returned rental keeps its original details');
r = await priya('GET', '/api/tasks?bucket=all'); assert.ok(!r.json.items.some((t: { subjectId: string }) => t.subjectId === r2)); ok('return cancels open tasks');
r = await priya('PATCH', `/api/rentals/${r2}`, { remarks: 'x' }); assert.equal(r.status, 409); ok('returned rental is read-only');
r = await priya('GET', `/api/returns?from=${day(0)}&to=${day(0)}&refundStatus=pending`); const row = r.json.items.find((x: { rentalId: string }) => x.rentalId === r2);
assert.ok(row && row.refundAmount === 2500 && row.machineCondition === 'damaged' && row.refundStatus === 'pending'); ok('returned-patient tracker with filters');
r = await priya('GET', `/api/refunds?q=${l2.phone}`); const rf2 = r.json.items[0]; assert.equal(rf2.bankAccountLast4, '9012'); assert.equal(rf2.deductions[0].amount, 500);
r = await admin('POST', `/api/refunds/${rf2.id}/approve`, {}); r = await admin('POST', `/api/refunds/${rf2.id}/paid`, { neftUtr: 'NEFT7654321', refundedOn: day(0) });
r = await priya('GET', `/api/returns?refundStatus=processed&from=${day(0)}&to=${day(0)}`); assert.ok(r.json.items.some((x: { rentalId: string }) => x.rentalId === r2)); ok('paying the refund shows as processed');
// report
r = await priya('GET', `/api/returns/report.csv?date=${day(0)}`); assert.equal(r.status, 200);
const line = r.text.split('\r\n').find((x: string) => x.includes('S11BE711066'))!;
assert.ok(line.includes('Smoke rental 1') && line.includes('2500') && line.includes('Damaged') && line.includes('Refund Processed') && line.includes('123456789012') && line.includes('HDFC0001234') && line.includes('Mask damaged')); ok('daily return report CSV has the exact values incl. bank details');
r = await priya('GET', `/api/returns/report.csv?date=${day(-3)}`); assert.ok(!r.text.includes('S11BE711066')); ok('report is filtered by date');
r = await ravi('GET', `/api/returns/report.csv?date=${day(0)}`); assert.ok(!r.text.includes('S11BE711066')); ok('report is branch-scoped');
r = await admin('GET', '/api/admin/audit-log?action=view_sensitive'); assert.ok(r.json.items.some((a: { entity: string }) => a.entity === 'return_report')); ok('report download is audit-logged');
// no refund
const l3 = await newLead('rental', 2);
r = await priya('POST', `/api/leads/${l3.id}/convert`, { type: 'rental', startDate: day(-3), monthlyRent: 1000, deposit: 0 }); assert.equal(r.status, 201); const r3 = r.json.subjectId;
r = await priya('POST', `/api/rentals/${r3}/return`, { machineCondition: 'good', refundStatus: 'not_applicable' }); assert.equal(r.status, 201); assert.equal(r.json.refundId, null);
r = await priya('GET', `/api/returns?refundStatus=not_applicable&from=${day(0)}&to=${day(0)}`); assert.ok(r.json.items.some((x: { rentalId: string }) => x.rentalId === r3)); ok('return with no refund is "not applicable"');
// sales: 6-month service reminders
const sixAgo = (() => { const d = new Date(Date.now() + 5.5 * 36e5); d.setUTCMonth(d.getUTCMonth() - 6); return d.toISOString().slice(0, 10); })();
const l4 = await newLead('sale', 3);
r = await priya('POST', `/api/leads/${l4.id}/convert`, { type: 'sale', soldOn: sixAgo, machinePrice: 43000, machine: 'BMC O2', serialNo: 'SK1BF317008' }); assert.equal(r.status, 201); const s4 = r.json.subjectId;
r = await priya('GET', `/api/sales/${s4}`); assert.equal(r.json.nextServiceOn, day(0)); assert.equal(r.json.serviceStatus, 'due_soon'); assert.equal(r.json.paymentStatus, 'unpaid'); ok('sale: next service = sold date + 6 months');
r = await priya('GET', '/api/tasks?bucket=today'); const svc = r.json.items.find((t: { subjectId: string }) => t.subjectId === s4); assert.ok(svc && svc.ruleCode === 'SALE_SERVICE_DUE'); ok('service reminder task generated');
r = await priya('POST', `/api/tasks/${svc.id}/done`, {}); assert.equal(r.status, 200);
r = await priya('GET', `/api/sales/${s4}`); assert.equal(r.json.lastServiceOn, day(0)); assert.ok(r.json.nextServiceOn > day(170) && r.json.nextServiceOn < day(190)); ok('completing the service task moves the next service 6 months on');
r = await priya('GET', '/api/tasks?bucket=all'); assert.ok(!r.json.items.some((t: { subjectId: string }) => t.subjectId === s4 && t.dueOn <= day(1))); ok('no duplicate service task');
r = await priya('POST', '/api/payments', { kind: 'sale', amount: 20000, mode: 'cash', subjectId: s4 }); assert.equal(r.status, 201);
r = await priya('GET', `/api/sales/${s4}`); assert.equal(r.json.paymentStatus, 'partial'); ok('sale payment status');
// sleep study
const l5 = await newLead('sleep_study', 4);
r = await priya('POST', `/api/leads/${l5.id}/convert`, { type: 'sleep_study', equipment: 'Porti 8', age: 66, weightKg: 100, height: '5.2', scheduledAt: new Date().toISOString() }); assert.equal(r.status, 201);
r = await priya('POST', `/api/leads/${(await newLead('sleep_study', 5)).id}/convert`, { type: 'sleep_study', age: 200 }); assert.equal(r.status, 400); ok('age is validated');
r = await priya('GET', '/api/sleep-studies'); assert.ok(r.json.items.some((x: { id: string; equipment: string; status: string }) => x.id === r.json.items[0].id && x.equipment === 'Porti 8' && x.status === 'scheduled' && x.age === 66 && x.weightKg === 100 && x.height === '5.2')); ok('sleep study conversion table fields');
// dashboard + lead remarks
r = await priya('GET', '/api/dashboard/operations'); assert.ok(r.json.activeRentals >= 1 && typeof r.json.pendingRefunds === 'number'); ok('operations dashboard counts');
r = await priya('POST', `/api/leads/${lead.id}/events`, { type: 'note', body: 'Prefers evening calls' }); r = await priya('GET', `/api/leads?q=${phone}`); assert.equal(r.json.items[0].latestNote, 'Prefers evening calls'); ok('lead remarks = latest note');

console.log('\nall checks passed');
