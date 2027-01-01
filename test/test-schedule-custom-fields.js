/**
 * Test: Schichtplan - eigene Felder (Registry)
 * Zweck: Der Verwaltungs-Router (/schedule/custom-fields) end-to-end - anlegen
 *        (jedes Mitglied), umbenennen/loeschen (nur Ersteller oder Admin, wie
 *        bei Schichttypen - ownTypeOrAdmin() liest ohnehin nur created_by).
 *        Ausserdem: das Loeschen eines Feldes kaskadiert ueber seine
 *        Schichttyp-Zuordnung UND bereits erfasste Werte (Migration 189,
 *        ON DELETE CASCADE) - direkt per SQL nachgewiesen, nicht nur ueber den
 *        Statuscode der Loeschung selbst.
 * Ausführen: npm run test:schedule-custom-fields
 *            (NICHT nackt `node --test test/test-schedule-custom-fields.js` -
 *            DB_PATH wird unten zwar vor jedem eigenen Top-Level-Code gesetzt,
 *            aber statische Imports werten VOR dem Rest dieser Datei aus, in
 *            Abhaengigkeits-Reihenfolge; server/db.js oeffnet die Datenbank
 *            beim eigenen Modul-Laden anhand von process.env.DB_PATH zu genau
 *            diesem fruehen Zeitpunkt. Ohne den Shell-Prefix des npm-Skripts
 *            (schon gesetzt, bevor der Node-Prozess ueberhaupt startet) laeuft
 *            das gegen die echte yuvomi.db im Repo.
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createAuthApp } from './auth-app.js';
import { get } from '../server/db.js';
import scheduleRouter from '../server/routes/schedule.js';

const database = get();
database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('cf-alice', 'Alice', 'x', 'member')").run();
database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('cf-bob', 'Bob', 'x', 'member')").run();
database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('cf-admin', 'Admin', 'x', 'admin')").run();

const ALICE = { id: 1, role: 'member' };
const BOB = { id: 2, role: 'member' };
const ADMIN = { id: 3, role: 'admin' };
const typeId = database.prepare("INSERT INTO schedule_shift_types (name, start_time, end_time, color) VALUES ('Period 3', '09:55', '10:40', '#B45309')").run().lastInsertRowid;

const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
let actor = ALICE;
const app = express();
app.use((req, _res, next) => {
  req.authUserId = actor.id;
  req.authRole = actor.role;
  req.session = { userId: actor.id, role: actor.role };
  next();
});
app.use(express.json());
app.use(defaultEmptyBody);
// The real prefixes, in the mount order of server/index.js: validateRequest()
// finds its operation by `req.baseUrl` (#2810).
app.use('/api/v1/schedule', scheduleRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((resolveServer) => server.on('listening', () => resolveServer(`http://127.0.0.1:${server.address().port}/api/v1/schedule`)));
test.after(() => server.close());

/** @param {string} method @param {string} path @param {any} [options] */
async function call(method, path, { as = ALICE, body } = {}) {
  actor = as;
  const headers = body === undefined ? {} : { 'Content-Type': 'application/json' };
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const contentType = response.headers.get('content-type') || '';
  return { status: response.status, body: contentType.includes('application/json') ? await response.json() : null };
}

test('a custom field may be added by anyone but only changed by its creator or an admin', async () => {
  const created = await call('POST', '/custom-fields', { as: ALICE, body: { name: 'Room' } });
  assert.equal(created.status, 201, 'every member may add a custom field');
  const fieldId = created.body.data.id;
  assert.equal(created.body.data.created_by, ALICE.id, 'the creator is recorded');

  const foreignRename = await call('PUT', `/custom-fields/${fieldId}`, { as: BOB, body: { name: 'Renamed by Bob' } });
  assert.equal(foreignRename.status, 403, 'a member does not rename someone else\'s field');

  const foreignDelete = await call('DELETE', `/custom-fields/${fieldId}`, { as: BOB });
  assert.equal(foreignDelete.status, 403, 'nor delete it');

  const ownRename = await call('PUT', `/custom-fields/${fieldId}`, { as: ALICE, body: { name: 'Room number' } });
  assert.equal(ownRename.status, 200);
  assert.equal(ownRename.body.data.name, 'Room number');

  const adminDelete = await call('DELETE', `/custom-fields/${fieldId}`, { as: ADMIN });
  assert.equal(adminDelete.status, 204, 'an admin may clean up any custom field');
});

test('name is required, trimmed, and capped at 100 characters', async () => {
  const empty = await call('POST', '/custom-fields', { as: ALICE, body: { name: '' } });
  assert.equal(empty.status, 400);

  const tooLong = await call('POST', '/custom-fields', { as: ALICE, body: { name: 'x'.repeat(101) } });
  assert.equal(tooLong.status, 400);

  const ok = await call('POST', '/custom-fields', { as: ALICE, body: { name: '  Instructor  ' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.name, 'Instructor');
  await call('DELETE', `/custom-fields/${ok.body.data.id}`, { as: ALICE });
});

test('PUT leaves the name alone when omitted, and a missing field is 404', async () => {
  const created = await call('POST', '/custom-fields', { as: ALICE, body: { name: 'Subject' } });
  const fieldId = created.body.data.id;

  const untouched = await call('PUT', `/custom-fields/${fieldId}`, { as: ALICE, body: {} });
  assert.equal(untouched.status, 200);
  assert.equal(untouched.body.data.name, 'Subject');

  const missing = await call('PUT', '/custom-fields/999999', { as: ADMIN, body: { name: 'Nothing' } });
  assert.equal(missing.status, 404);

  await call('DELETE', `/custom-fields/${fieldId}`, { as: ALICE });
});

test('GET lists fields alphabetically', async () => {
  const zebra = await call('POST', '/custom-fields', { as: ALICE, body: { name: 'Zebra' } });
  const apple = await call('POST', '/custom-fields', { as: ALICE, body: { name: 'Apple' } });
  const list = await call('GET', '/custom-fields', { as: ALICE });
  assert.equal(list.status, 200);
  const names = list.body.data.map((f) => f.name);
  assert.ok(names.indexOf('Apple') < names.indexOf('Zebra'), 'alphabetical, case-insensitive ordering');
  await call('DELETE', `/custom-fields/${zebra.body.data.id}`, { as: ALICE });
  await call('DELETE', `/custom-fields/${apple.body.data.id}`, { as: ALICE });
});

test('deleting a field cascades to its shift-type attachment and any recorded values', async () => {
  const created = await call('POST', '/custom-fields', { as: ALICE, body: { name: 'Cascade me' } });
  const fieldId = created.body.data.id;

  const stfId = database.prepare('INSERT INTO schedule_shift_type_fields (shift_type_id, custom_field_id, position, show_in_overlay) VALUES (?, ?, 0, 1)').run(typeId, fieldId).lastInsertRowid;
  const valueId = database.prepare("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('pattern_day', 1, ?, 'Room 204')").run(fieldId).lastInsertRowid;

  assert.equal(database.prepare('SELECT count(*) AS c FROM schedule_shift_type_fields WHERE id = ?').get(stfId).c, 1);
  assert.equal(database.prepare('SELECT count(*) AS c FROM schedule_custom_field_values WHERE id = ?').get(valueId).c, 1);

  const deleted = await call('DELETE', `/custom-fields/${fieldId}`, { as: ALICE });
  assert.equal(deleted.status, 204);

  assert.equal(database.prepare('SELECT count(*) AS c FROM schedule_shift_type_fields WHERE id = ?').get(stfId).c, 0, 'the attachment is gone too');
  assert.equal(database.prepare('SELECT count(*) AS c FROM schedule_custom_field_values WHERE id = ?').get(valueId).c, 0, 'the recorded value is gone too');
});

test('schedule_custom_field_values rejects an empty or overlong value at the schema level', () => {
  const fieldId = database.prepare("INSERT INTO schedule_custom_fields (name) VALUES ('Constraint check')").run().lastInsertRowid;
  assert.throws(() => database.prepare("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('override', 1, ?, '')").run(fieldId));
  assert.throws(() => database.prepare("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('override', 1, ?, ?)").run(fieldId, 'x'.repeat(501)));
  database.prepare("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('override', 1, ?, 'ok')").run(fieldId);
  database.prepare('DELETE FROM schedule_custom_fields WHERE id = ?').run(fieldId);
});

// --------------------------------------------------------
// User deletion cascade (server/auth.js DELETE /users/:id, audit finding):
// schedule_patterns/schedule_overrides/schedule_extra_shifts all cascade away
// with the user (FK CASCADE on user_id), but schedule_custom_field_values is
// polymorphic (entry_type/entry_id, no real FK - same compromise
// reminders.entity_id makes) and does NOT ride that cascade. Exercised against
// the REAL route (not a re-implementation of its cleanup SQL), the same way
// this file already goes through the real schedule router for every other
// cascade above.
// --------------------------------------------------------
const { router: authRouter } = await import('../server/auth.js');
let deleteActor = ADMIN;
const CSRF = 'a'.repeat(64);
const authApp = await createAuthApp({
  auth: (req, _res, next) => {
    req.session = { userId: deleteActor.id, role: deleteActor.role, csrfToken: CSRF };
    next();
  },
  routers: [authRouter],
});
const authServer = authApp.listen(0, '127.0.0.1');
const authBaseUrl = await new Promise((r) => authServer.on('listening', () => r(`http://127.0.0.1:${authServer.address().port}`)));
test.after(() => authServer.close());

test('deleting a user cleans up schedule_custom_field_values left behind by their pattern days, overrides, and extra shifts', async () => {
  const doomed = database.prepare(
    "INSERT INTO users (username, display_name, password_hash, role) VALUES ('cf-doomed', 'Doomed', 'x', 'member')"
  ).run().lastInsertRowid;
  const field = database.prepare("INSERT INTO schedule_custom_fields (name) VALUES ('Doomed field')").run().lastInsertRowid;

  const patternId = database.prepare(
    "INSERT INTO schedule_patterns (user_id, name, anchor_date, cycle_length) VALUES (?, 'Doomed pattern', '2027-01-01', 1)"
  ).run(doomed).lastInsertRowid;
  const dayId = database.prepare('INSERT INTO schedule_pattern_days (pattern_id, position, shift_type_id) VALUES (?, 0, ?)').run(patternId, typeId).lastInsertRowid;
  database.prepare("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('pattern_day', ?, ?, 'p')").run(dayId, field);

  database.prepare('INSERT INTO schedule_overrides (user_id, date_key, shift_type_id) VALUES (?, ?, ?)').run(doomed, '2027-01-05', typeId);
  const overrideId = database.prepare('SELECT id FROM schedule_overrides WHERE user_id = ? AND date_key = ?').get(doomed, '2027-01-05').id;
  database.prepare("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('override', ?, ?, 'o')").run(overrideId, field);

  database.prepare('INSERT INTO schedule_extra_shifts (user_id, date_key, shift_type_id) VALUES (?, ?, ?)').run(doomed, '2027-01-06', typeId);
  const extraId = database.prepare('SELECT id FROM schedule_extra_shifts WHERE user_id = ? AND date_key = ?').get(doomed, '2027-01-06').id;
  database.prepare("INSERT INTO schedule_custom_field_values (entry_type, entry_id, custom_field_id, value) VALUES ('extra_shift', ?, ?, 'e')").run(extraId, field);

  assert.equal(database.prepare('SELECT COUNT(*) AS c FROM schedule_custom_field_values WHERE custom_field_id = ?').get(field).c, 3,
    'sanity: all three per-occurrence values exist before deletion');

  deleteActor = ADMIN;
  const res = await fetch(`${authBaseUrl}/api/v1/auth/users/${doomed}`, { method: 'DELETE', headers: { 'X-CSRF-Token': CSRF } });
  assert.equal(res.status, 200, JSON.stringify(await res.json().catch(() => null)));

  assert.equal(database.prepare('SELECT 1 FROM users WHERE id = ?').get(doomed), undefined, 'the user itself is gone');
  assert.equal(database.prepare('SELECT COUNT(*) AS c FROM schedule_custom_field_values WHERE custom_field_id = ?').get(field).c, 0,
    'pattern_day/override/extra_shift custom field values must not survive the deletion of the user whose rows they were attached to - '
    + 'entry_id carries no real foreign key for a schema-level cascade to ride on');

  database.prepare('DELETE FROM schedule_custom_fields WHERE id = ?').run(field);
});

// Taking a field off a shift type keeps what was recorded, as up to v2.104.0: attached again, the values are back. While
// it is off, no read shows them and no write may drop them.
test('a field taken off a shift type keeps its values: hidden, untouched by every write, back with the field', async () => {
  const { default: daysRouter } = await import('../server/routes/schedule-days.ts');
  const { default: extrasRouter } = await import('../server/routes/schedule-extras.js');
  const more = express();
  more.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => { req.authUserId = ADMIN.id; req.authRole = ADMIN.role; req.session = { userId: ADMIN.id, role: ADMIN.role }; next(); });
  more.use(express.json(), defaultEmptyBody);
  more.use('/api/v1/schedule/extras', extrasRouter);
  more.use('/api/v1/schedule', daysRouter, scheduleRouter);
  more.use(createErrorHandler({ warn: () => {}, error: () => {} }));
  const other = more.listen(0, '127.0.0.1');
  await new Promise((done) => other.on('listening', done));
  test.after(() => other.close());
  const api = async (/** @type {string} */ method, /** @type {string} */ path, /** @type {any} */ body = undefined) => {
    const response = await fetch(`http://127.0.0.1:${/** @type {any} */ (other.address()).port}/api/v1/schedule${path}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = response.status === 204 ? null : await response.json();
    assert.ok(response.status < 300, `${method} ${path}: ${response.status} ${json?.error}`);
    return json?.data;
  };

  const typeA = (await api('POST', '/shift-types', { name: 'Detach A', start_time: '06:00', end_time: '14:00', color: '#0891B2' })).id;
  const typeB = (await api('POST', '/shift-types', { name: 'Detach B', start_time: '14:00', end_time: '22:00', color: '#D946EF' })).id;
  const keep = (await api('POST', '/custom-fields', { name: 'Keeps' })).id;
  const gone = (await api('POST', '/custom-fields', { name: 'Comes off' })).id;
  const attach = (/** @type {number} */ type, /** @type {number[]} */ fields) => api('PUT', `/shift-types/${type}/fields`, { fields: fields.map((/** @type {number} */ id, /** @type {number} */ position) => ({ custom_field_id: id, position, show_in_overlay: false })) });
  await attach(typeA, [keep, gone]);
  await attach(typeB, [keep]);
  const both = { [keep]: 'stays', [gone]: 'Maths' };
  const shown = { [keep]: 'stays' };
  for (const date of ['2032-01-01', '2032-01-02', '2032-01-03', '2032-01-04']) await api('PUT', `/overrides/${date}`, { user_id: 1, shift_type_id: typeA, note: null, field_values: both });
  await api('POST', '/extras/fill', { user_id: 1, from: '2032-01-05', to: '2032-01-05', shift_type_id: typeA, field_values: both });
  let extraId = (await api('GET', '/extras?user_id=1&from=2032-01-05&to=2032-01-05'))[0].id;
  const pattern = (await api('POST', '/patterns', { user_id: 1, name: 'Detach', anchor_date: '2032-02-02', cycle_length: 7 })).id;
  await api('PUT', `/patterns/${pattern}/days`, { days: [{ position: 0, shift_type_id: typeA, field_values: both }] });

  await attach(typeA, [keep]);
  const stored = (/** @type {string} */ entryType) => database.prepare('SELECT count(*) AS c FROM schedule_custom_field_values WHERE entry_type = ? AND custom_field_id = ?').get(entryType, gone).c;
  const untouched = (/** @type {string} */ after) => assert.deepEqual([stored('override'), stored('extra_shift'), stored('pattern_day')], [4, 1, 1], `${after}: the values of the field that is off stay stored`);
  untouched('taking the field off');

  const rows = await api('GET', '/overrides?user_id=1&from=2032-01-01&to=2032-01-04');
  assert.deepEqual(rows.map((/** @type {any} */ row) => row.field_values), [shown, shown, shown, shown]);
  assert.deepEqual(rows[0].detached_field_values, { [gone]: 'Maths' });
  const entries = (await api('GET', '/entries?user_id=1&from=2032-01-01&to=2032-02-02')).entries;
  assert.ok(entries.length >= 6 && entries.every((/** @type {any} */ entry) => !(String(gone) in entry.field_values)), 'no entry shows it');
  assert.deepEqual((await api('GET', `/patterns/${pattern}/days`))[0].field_values, shown);
  assert.deepEqual((await api('GET', '/extras?user_id=1&from=2032-01-05&to=2032-01-05'))[0].field_values, shown);

  // Each write sends back what it was given.
  await api('PUT', '/overrides/2032-01-01', { user_id: 1, shift_type_id: typeA, note: 'saved', field_values: shown });
  await api('PUT', '/overrides/bulk', { user_id: 1, days: [{ date_key: '2032-01-02', shift_type_id: typeA, field_values: shown }], clear: [] });
  await api('POST', '/overrides/fill', { user_id: 1, from: '2032-01-03', to: '2032-01-03', shift_type_id: typeA, field_values: shown });
  await api('PUT', '/days/2032-01-04', { user_id: 1, main: { shift_type_id: typeA, field_values: shown } });
  await api('PUT', `/extras/${extraId}`, { note: 'saved', field_values: shown });
  await api('PUT', `/patterns/${pattern}/days`, { days: [{ position: 0, shift_type_id: typeA, field_values: shown }] });
  untouched('saving');

  // Another shift type is answered with the way back, which brings them along.
  const changed = await api('PUT', '/days/2032-01-04', { user_id: 1, main: { shift_type_id: typeB } });
  await api('PUT', '/days/2032-01-04', { user_id: 1, main: changed.previous.main });
  untouched('changing the shift type and undoing');
  // An extra shift written anew with the same type, as its dialog does.
  const [row] = await api('GET', '/extras?user_id=1&from=2032-01-05&to=2032-01-05');
  assert.deepEqual(row.detached_field_values, { [gone]: 'Maths' });
  const anew = { user_id: 1, shift_type_id: typeA, field_values: row.field_values, detached_field_values: row.detached_field_values };
  await api('POST', '/extras/fill', { ...anew, from: '2032-01-05', to: '2032-01-05' });
  await api('DELETE', `/extras/${row.id}`);
  const [moved] = await api('GET', '/extras?user_id=1&from=2032-01-05&to=2032-01-05');
  await api('POST', '/extras', { ...anew, date_key: '2032-01-05' });
  const second = (await api('GET', '/extras?user_id=1&from=2032-01-05&to=2032-01-05')).find((/** @type {any} */ item) => item.id !== moved.id);
  assert.deepEqual(second.detached_field_values, { [gone]: 'Maths' });
  await api('DELETE', `/extras/${second.id}`);
  extraId = moved.id;
  untouched('writing an extra shift anew');

  // Removed and undone: the day sheet (PUT /days answers the way back) and the month (bulk, with the rows as read).
  const removed = await api('PUT', '/days/2032-01-04', { user_id: 1, main: null });
  await api('PUT', '/days/2032-01-04', { user_id: 1, main: removed.previous.main });
  const dropped = await api('PUT', '/days/2032-01-05', { user_id: 1, extras: { remove: [extraId] } });
  await api('PUT', '/days/2032-01-05', { user_id: 1, extras: dropped.previous.extras });
  const [held] = await api('GET', '/overrides?user_id=1&from=2032-01-03&to=2032-01-03');
  await api('PUT', '/overrides/bulk', { user_id: 1, clear: ['2032-01-03'], days: [] });
  await api('PUT', '/overrides/bulk', { user_id: 1, days: [{ date_key: '2032-01-03', shift_type_id: typeA, field_values: held.field_values, detached_field_values: held.detached_field_values }], clear: [] });
  untouched('removing and undoing');

  await attach(typeA, [keep, gone]);
  assert.deepEqual((await api('GET', '/overrides?user_id=1&from=2032-01-01&to=2032-01-04')).map((/** @type {any} */ row) => row.field_values), [both, both, both, both]);
  assert.deepEqual((await api('GET', `/patterns/${pattern}/days`))[0].field_values, both);
  assert.deepEqual((await api('GET', '/extras?user_id=1&from=2032-01-05&to=2032-01-05'))[0].field_values, both);
});

// A value belongs to the shift type it was entered with: another type must not show it, whichever write changes it.
test('another shift type leaves no old value behind, on any write', async () => {
  const { default: daysRouter } = await import('../server/routes/schedule-days.ts');
  const { default: extrasRouter } = await import('../server/routes/schedule-extras.js');
  const more = express();
  more.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => { req.authUserId = ADMIN.id; req.authRole = ADMIN.role; req.session = { userId: ADMIN.id, role: ADMIN.role }; next(); });
  more.use(express.json(), defaultEmptyBody);
  more.use('/api/v1/schedule/extras', extrasRouter);
  more.use('/api/v1/schedule', daysRouter, scheduleRouter);
  more.use(createErrorHandler({ warn: () => {}, error: () => {} }));
  const other = more.listen(0, '127.0.0.1');
  await new Promise((done) => other.on('listening', done));
  test.after(() => other.close());
  const api = async (/** @type {string} */ method, /** @type {string} */ path, /** @type {any} */ body = undefined) => {
    const response = await fetch(`http://127.0.0.1:${/** @type {any} */ (other.address()).port}/api/v1/schedule${path}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const json = response.status === 204 ? null : await response.json();
    assert.ok(response.status < 300, `${method} ${path}: ${response.status} ${json?.error}`);
    return json?.data;
  };
  const type = async (/** @type {string} */ name) => (await api('POST', '/shift-types', { name, start_time: '06:00', end_time: '14:00', color: '#0891B2' })).id;
  const [typeA, typeB] = [await type('Other A'), await type('Other B')];
  const field = (await api('POST', '/custom-fields', { name: 'Topic' })).id;
  const attach = (/** @type {number} */ id, /** @type {boolean} */ on) => api('PUT', `/shift-types/${id}/fields`, { fields: on ? [{ custom_field_id: field, position: 0, show_in_overlay: false }] : [] });
  await attach(typeA, true);
  await attach(typeB, true);

  /** Writes a value on an entry of type A and takes the field off A: detached from the old type, attached to the new. */
  const held = async (/** @type {string} */ date) => {
    await attach(typeA, true);
    await api('PUT', `/overrides/${date}`, { user_id: 1, shift_type_id: typeA, note: null, field_values: { [field]: 'Maths' } });
    await api('POST', '/extras', { user_id: 1, date_key: date, shift_type_id: typeA, field_values: { [field]: 'Maths' } });
    await attach(typeA, false);
    return (await api('GET', `/extras?user_id=1&from=${date}&to=${date}`))[0].id;
  };
  const shown = async (/** @type {string} */ date) => (await api('GET', `/entries?user_id=1&from=${date}&to=${date}`)).entries.map((/** @type {any} */ entry) => entry.field_values);

  /** @type {[string, (date: string, extraId: number) => Promise<unknown>][]} */
  const ways = [
    ['PUT /overrides and PUT /extras', async (date, extraId) => { await api('PUT', `/overrides/${date}`, { user_id: 1, shift_type_id: typeB, note: null, field_values: {} }); await api('PUT', `/extras/${extraId}`, { shift_type_id: typeB }); }],
    ['bulk', async (date, extraId) => { await api('PUT', '/overrides/bulk', { user_id: 1, days: [{ date_key: date, shift_type_id: typeB }], clear: [] }); await api('PUT', `/extras/${extraId}`, { shift_type_id: typeB }); }],
    ['fill', async (date, extraId) => { await api('POST', '/overrides/fill', { user_id: 1, from: date, to: date, shift_type_id: typeB }); await api('PUT', `/extras/${extraId}`, { shift_type_id: typeB, field_values: {} }); }],
    ['PUT /days', async (date, extraId) => { await api('PUT', `/days/${date}`, { user_id: 1, main: { shift_type_id: typeB }, extras: { update: [{ id: extraId, shift_type_id: typeB }] } }); }],
  ];
  for (const [index, [name, write]] of ways.entries()) {
    const date = `2033-01-0${index + 1}`;
    await write(date, await held(date));
    assert.deepEqual(await shown(date), [{}, {}], `${name}: the new type shows no value of the old one`);
  }

  // A, a free day, A again.
  await held('2033-02-01');
  await api('PUT', '/overrides/bulk', { user_id: 1, days: [{ date_key: '2033-02-01', shift_type_id: null }], clear: [] });
  await api('PUT', '/overrides/bulk', { user_id: 1, days: [{ date_key: '2033-02-01', shift_type_id: typeA }], clear: [] });
  await attach(typeA, true);
  assert.deepEqual((await api('GET', '/overrides?user_id=1&from=2033-02-01&to=2033-02-01'))[0].field_values, {});
});
