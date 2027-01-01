/**
 * Test: module rights on the plan routes over the REAL server - a read-only
 * member reads and writes nothing, one without access reaches nothing. The
 * in-process suite (test-schedule-plans.js) never passes this gate.
 * Run: node --test test/test-schedule-plans-gate.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { startTestServer, cookieHeader } from './server-ready.js';

const { baseUrl: BASE } = await startTestServer({
  name: 'schedule-plans-gate',
  env: { SESSION_SECRET: 'test-schedule-plans-gate-secret-min32c' },
});

async function login(/** @type {any} */ username, /** @type {any} */ password) {
  const res = await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
  assert.equal(res.status, 200, `login ${username}`);
  const cookie = cookieHeader(res.headers.get('set-cookie'));
  const me = await (await fetch(`${BASE}/api/v1/auth/me`, { headers: { Cookie: cookie } })).json();
  const headers = { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': me.csrfToken };
  return async (/** @type {any} */ method, /** @type {any} */ path, /** @type {any} */ body = undefined, /** @type {any} */ extra = {}) => {
    const reply = await fetch(`${BASE}/api/v1${path}`, { method, headers: { ...headers, ...extra }, body: body ? JSON.stringify(body) : undefined });
    let json = null;
    try { json = await reply.json(); } catch { /* 204 */ }
    return { status: reply.status, body: json };
  };
}

await fetch(`${BASE}/api/v1/auth/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', display_name: 'Admin', password: 'adminpass123' }) });
const admin = await login('admin', 'adminpass123');
const created = await admin('POST', '/auth/users', { username: 'member1', display_name: 'Member', password: 'memberpass123' });
assert.equal(created.status, 201);
const memberId = created.body.user.id;
const member = await login('member1', 'memberpass123');

const access = async (/** @type {any} */ level) => assert.equal((await admin('PUT', `/permissions/user/${memberId}`, { modules: { schedule: level } })).status, 200);

// The member's own rows, so a refusal is about the right and not the owner.
const subject = (await admin('POST', '/schedule/subjects', { user_id: memberId, name: 'Maths' })).body.data;
const plan = (await admin('POST', '/schedule/plans', { user_id: memberId, name: 'School', category: 'school', items: [{ weekday: 1, title: 'x', start_time: '08:00', end_time: '09:00' }] })).body.data;
const shift = (await admin('POST', '/schedule/shift-types', { name: 'Early', start_time: '06:00', end_time: '14:00' })).body.data;
await admin('PUT', '/schedule/overrides/2027-01-05', { user_id: memberId, shift_type_id: shift.id, note: null, field_values: {} });
const extra = (await admin('POST', '/schedule/extras', { user_id: memberId, date_key: '2027-01-05', shift_type_id: shift.id })).body.data;
const pattern = (await admin('POST', '/schedule/patterns', { user_id: memberId, name: 'R', anchor_date: '2027-01-04', cycle_length: 7 })).body.data;

const whole = { shift_type_id: shift.id, note: null, field_values: {}, start_time: '07:00', end_time: '10:00' };
const reads = ['/schedule/subjects', '/schedule/plans', `/schedule/plans/${plan.id}`, '/schedule/entries?from=2027-01-04&to=2027-01-05'];
const writes = [
  ['POST', '/schedule/subjects', { name: 'y' }],
  ['PUT', `/schedule/subjects/${subject.id}`, { name: 'y' }],
  ['DELETE', `/schedule/subjects/${subject.id}`],
  ['POST', '/schedule/plans', { name: 'y', category: 'other' }],
  ['PUT', `/schedule/plans/${plan.id}`, { revision: 1, name: 'y' }],
  ['DELETE', `/schedule/plans/${plan.id}?revision=1`],
  ['PUT', '/schedule/day-changes', { changes: [{ item_id: plan.items[0].id, date_key: '2027-01-04', cancelled: true }] }],
  ['PUT', '/schedule/overrides/2027-01-05', whole],
  ['PUT', '/schedule/overrides/bulk', { user_id: memberId, days: [], clear: ['2027-01-05'] }],
  ['PUT', `/schedule/extras/${extra.id}`, { start_time: '07:00', end_time: '10:00' }],
  ['PUT', '/schedule/days/2027-01-05', { main: null }],
  ['POST', `/schedule/patterns/${pattern.id}/convert`, { dry_run: true }],
];

test('read-only: every read answers, every write is refused', async () => {
  await access('read');
  for (const path of reads) assert.equal((await member('GET', path)).status, 200, path);
  for (const [method, path, body] of writes) assert.equal((await member(method, path, body)).status, 403, `${method} ${path}`);
});

test('no access: reads and writes are refused', async () => {
  await access('none');
  for (const path of reads) assert.equal((await member('GET', path)).status, 403, path);
  for (const [method, path, body] of writes) assert.equal((await member(method, path, body)).status, 403, `${method} ${path}`);
});

test('write: the member changes their own plan', async () => {
  await access('write');
  assert.equal((await member('PUT', `/schedule/plans/${plan.id}`, { revision: 1, name: 'Mine' })).status, 200);
  assert.equal((await member('PUT', '/schedule/days/2027-01-05', { main: whole })).status, 200);
  // A repeat with the same Idempotency-Key answers the first answer and adds nothing.
  const add = { extras: { add: [{ shift_type_id: shift.id }] } };
  const first = await member('PUT', '/schedule/days/2027-01-06', add, { 'Idempotency-Key': 'day-1' });
  const again = await member('PUT', '/schedule/days/2027-01-06', add, { 'Idempotency-Key': 'day-1' });
  assert.deepEqual(again.body, first.body);
  assert.equal((await member('GET', '/schedule/extras?from=2027-01-06&to=2027-01-06')).body.data.length, 1);
  // Express also routes these spellings here, so the key has to hold on them.
  for (const [day, spelled] of [['2027-01-07', '/schedule/days/2027-01-07/'], ['2027-01-08', '/Schedule/Days/2027-01-08']]) {
    const once = await member('PUT', spelled, add, { 'Idempotency-Key': `key-${day}` });
    assert.equal(once.status, 200, spelled);
    assert.deepEqual((await member('PUT', spelled, add, { 'Idempotency-Key': `key-${day}` })).body, once.body);
    assert.equal((await member('GET', `/schedule/extras?from=${day}&to=${day}`)).body.data.length, 1, spelled);
  }
});
