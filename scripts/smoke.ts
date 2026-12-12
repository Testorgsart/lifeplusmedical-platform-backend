// End-to-end check against a running API with the dev seed (pnpm db:seed, seed-reminders, reseed-users).
// Run: pnpm exec tsx scripts/smoke.ts   (API_URL defaults to http://localhost:3000). Exits non-zero on the first failure.
import assert from 'node:assert/strict';

const URL = process.env.API_URL ?? 'http://localhost:3000';
const PW = process.env.TEST_PASSWORD ?? 'Test@123';

async function session(username: string, password: string) {
  const res = await fetch(`${URL}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password }) });
  assert.equal(res.status, 200, `login ${username}`);
  const cookie = res.headers.get('set-cookie')!.split(';')[0];
  return async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${URL}${path}`, { method, headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text();
    return { status: r.status, json: text ? JSON.parse(text) : null };
  };
}
const ok = (label: string) => console.log(`ok  ${label}`);
const day = (n: number) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

const priya = await session('priya.udupi', PW);
const ravi = await session('ravi.mangalore', PW);
const phone = `9${String(Date.now()).slice(-9)}`;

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
r = await priya('POST', `/api/leads/${lead.id}/convert`, { type: 'rental', startDate: day(0), endDate: day(31), monthlyRent: 1500, deposit: 5000 });
assert.equal(r.status, 201); const rental = r.json; ok('convert lead to rental');
r = await priya('POST', `/api/leads/${lead.id}/convert`, { type: 'sale', soldOn: day(0), machinePrice: 1 }); assert.equal(r.status, 409); ok('cannot convert twice');
r = await priya('GET', '/api/tasks?bucket=all'); const mine = r.json.items.filter((t: { subjectId: string }) => t.subjectId === rental.subjectId);
const titles = mine.map((t: { title: string }) => t.title);
assert.equal(mine.filter((t: { title: string }) => t.title.startsWith('Rental ending')).length, 6, 'six end-check tasks');
assert.ok(titles.some((t: string) => t.includes('day 15')), 'day-15 report'); assert.ok(titles.some((t: string) => t.includes('day 30')), 'day-30 report');
assert.ok(!r.json.items.some((t: { subjectId: string }) => t.subjectId === lead.id), 'follow-up cancelled on conversion'); ok('rental reminders generated, follow-up cancelled');

// extend then end early
r = await priya('PATCH', `/api/rentals/${rental.subjectId}`, { endDate: day(61) }); assert.equal(r.status, 200);
r = await priya('GET', '/api/tasks?bucket=all'); const extended = r.json.items.filter((t: { subjectId: string; title: string }) => t.subjectId === rental.subjectId && t.title.startsWith('Rental ending')).map((t: { dueOn: string }) => t.dueOn).sort();
assert.deepEqual(extended, [-6, -5, -4, -3, -2, -1].map((n) => day(61 + n)).filter((d) => d >= day(0))); ok('extension moves the end-check tasks');
r = await priya('PATCH', `/api/rentals/${rental.subjectId}`, { status: 'ended' });
r = await priya('GET', '/api/tasks?bucket=all'); assert.ok(!r.json.items.some((t: { subjectId: string }) => t.subjectId === rental.subjectId)); ok('ending the rental cancels its tasks');

// task actions + message
r = await priya('PATCH', `/api/leads/${lead.id}`, {}); assert.equal(r.status, 409); ok('converted lead is locked');
r = await priya('POST', '/api/messages/prepare', { template: 'rental_end_reminder', subjectType: 'rental', subjectId: rental.subjectId });
assert.equal(r.status, 200); assert.ok(r.json.url.startsWith(`https://wa.me/91${phone}?text=`)); assert.ok(r.json.text.includes(day(61))); ok('WhatsApp message prepared');
r = await ravi('POST', '/api/messages/prepare', { template: 'follow_up', subjectType: 'rental', subjectId: rental.subjectId }); assert.equal(r.status, 404); ok('other branch cannot prepare messages');

console.log('\nall checks passed');
