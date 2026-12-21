/**
 * Test: an imported birthday follows the date of its contact (#2124)
 * Purpose: one direction only, contact to birthday. Both writers of
 *          `contacts.birthday` (PUT /contacts/:id and the CardDAV sync) carry
 *          the date into the linked birthday, its calendar entry and reminder,
 *          until somebody changed the date in Birthdays. Plus the backfill of
 *          migration 294, which never marks a row a person may have dated.
 * Run: node --test test/test-birthday-follows-contact.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { migrateTo, openSchemaDb } from './helpers/schema-db.js';

const express = createRequire(import.meta.url)('express');
const dbmod = await import('../server/db.js');
const { default: birthdaysRouter } = await import('../server/routes/birthdays.js');
const { default: contactsRouter } = await import('../server/routes/contacts.js');
const carddav = await import('../server/services/cardav-sync.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const db = dbmod.get();

const USER = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('u','U','x','admin')").run().lastInsertRowid;

const app = express();
app.use(express.json());
app.use((/** @type {any} */ req, /** @type {any} */ _res, /** @type {any} */ next) => {
  req.authUserId = USER;
  req.authRole = 'admin';
  req.session = { userId: USER, role: 'admin' };
  next();
});
app.use('/api/v1/birthdays', birthdaysRouter);
app.use('/api/v1/contacts', contactsRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}/api/v1`)));
test.after(() => server.close());

/** @param {string} method @param {string} path @param {object} [body] */
async function call(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = res.status === 204 ? null : await res.json();
  assert.ok(res.status < 300, `${method} ${path}: ${res.status} ${JSON.stringify(json)}`);
  return json?.data;
}

let n = 0;
/** A contact with a date, imported into Birthdays. */
/** @param {string} date */
async function imported(date, extra = {}) {
  const contact = await call('POST', '/contacts', { name: `Person ${++n}`, category: 'misc', birthday: date, ...extra });
  await call('POST', '/birthdays/import', { contact_ids: [contact.id] });
  return { contact, birthday: rowOf(contact.id) };
}

function rowOf(/** @type {number} */ contactId) {
  return db.prepare('SELECT * FROM birthdays WHERE contact_id = ?').get(contactId);
}
const byId = (/** @type {number} */ id) => db.prepare('SELECT * FROM birthdays WHERE id = ?').get(id);

function artifacts(/** @type {any} */ birthday) {
  const event = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(birthday.calendar_event_id);
  const reminders = db.prepare("SELECT remind_at FROM reminders WHERE entity_type = 'event' AND entity_id = ?")
    .all(birthday.calendar_event_id);
  return { event, reminders: reminders.map((/** @type {any} */ r) => r.remind_at.slice(5, 10)) };
}

/** @param {number} birthdayId @param {string} date */
function assertDate(birthdayId, date, yearUnknown = 0) {
  const row = byId(birthdayId);
  assert.equal(row.birth_date, date);
  assert.equal(row.year_unknown, yearUnknown);
  const { event, reminders } = artifacts(row);
  assert.equal(event.start_datetime, date, 'calendar entry');
  assert.deepEqual(reminders, [date.slice(5)], 'reminder');
}

test('a date changed on the contact reaches birthday, calendar entry and reminder', async () => {
  const { contact, birthday } = await imported('1980-02-03');
  await call('PUT', `/contacts/${contact.id}`, { birthday: '1981-04-05' });
  assertDate(birthday.id, '1981-04-05');
  assert.match(artifacts(byId(birthday.id)).event.description, /1981/);
});

test('year unknown follows in both directions, a 1604 placeholder never becomes a year', async () => {
  const { contact, birthday } = await imported('1980-02-03');
  await call('PUT', `/contacts/${contact.id}`, { birthday: '1980-06-07', birthday_year_unknown: true });
  assertDate(birthday.id, '2000-06-07', 1);
  await call('PUT', `/contacts/${contact.id}`, { birthday: '1975-06-07', birthday_year_unknown: false });
  assertDate(birthday.id, '1975-06-07');
  await call('PUT', `/contacts/${contact.id}`, { birthday: '1604-08-09' });
  assertDate(birthday.id, '2000-08-09', 1);
});

test('a date changed in Birthdays is never overwritten by the contact again', async () => {
  const { contact, birthday } = await imported('1980-02-03');
  await call('PUT', `/birthdays/${birthday.id}`, { birth_date: '1980-03-04' });
  await call('PUT', `/contacts/${contact.id}`, { birthday: '1981-04-05' });
  assertDate(birthday.id, '1980-03-04');
});

test('turning "year unknown" on in Birthdays counts as changing the date', async () => {
  const { contact, birthday } = await imported('1980-02-03');
  await call('PUT', `/birthdays/${birthday.id}`, { year_unknown: true });
  await call('PUT', `/contacts/${contact.id}`, { birthday: '1981-04-05' });
  assertDate(birthday.id, '2000-02-03', 1);
});

test('other edits in Birthdays, the same date sent back included, keep it following', async () => {
  const { contact, birthday } = await imported('1980-02-03');
  await call('PUT', `/birthdays/${birthday.id}`, {
    birth_date: '1980-02-03', year_unknown: false, notes: 'cake', name: 'Nickname', contact_id: contact.id,
  });
  await call('PUT', `/contacts/${contact.id}`, { birthday: '1981-04-05' });
  assertDate(birthday.id, '1981-04-05');
  assert.equal(byId(birthday.id).name, 'Nickname', 'the name does not follow');
  assert.equal(byId(birthday.id).notes, 'cake');
});

test('a hand-made link does not follow, and re-linking ends the following', async () => {
  const contact = await call('POST', '/contacts', { name: 'Hand Linked', category: 'misc', birthday: '1980-02-03' });
  const manual = await call('POST', '/birthdays', { name: 'Hand Linked', birth_date: '1970-01-01', contact_id: contact.id });
  await call('PUT', `/contacts/${contact.id}`, { birthday: '1981-04-05' });
  assert.equal(byId(manual.id).birth_date, '1970-01-01');

  const other = await imported('1990-10-11');
  await call('PUT', `/birthdays/${other.birthday.id}`, { contact_id: null });
  await call('PUT', `/birthdays/${other.birthday.id}`, { contact_id: other.contact.id });
  await call('PUT', `/contacts/${other.contact.id}`, { birthday: '1991-11-12' });
  assert.equal(byId(other.birthday.id).birth_date, '1990-10-11');
});

test('a date removed from the contact keeps the birthday, a new one reaches it again', async () => {
  const { contact, birthday } = await imported('1980-02-03');
  await call('PUT', `/contacts/${contact.id}`, { birthday: null });
  assertDate(birthday.id, '1980-02-03');
  await call('PUT', `/contacts/${contact.id}`, { birthday: '1982-05-06' });
  assertDate(birthday.id, '1982-05-06');
});

test('a deleted contact leaves the birthday as a local entry', async () => {
  const { contact, birthday } = await imported('1980-02-03');
  await call('DELETE', `/contacts/${contact.id}`);
  assert.equal(byId(birthday.id).contact_id, null);
  assertDate(birthday.id, '1980-02-03');
});

test('saving the contact again writes nothing to birthday or calendar', async () => {
  const { contact, birthday } = await imported('1980-02-03');
  db.prepare("UPDATE calendar_events SET color = '#000000' WHERE id = ?").run(birthday.calendar_event_id);
  const before = db.prepare('SELECT total_changes() AS n').get().n;
  const reminder = db.prepare('SELECT id FROM reminders WHERE entity_id = ?').get(birthday.calendar_event_id).id;
  const { followContactBirthday } = await import('../server/services/birthdays.js');
  followContactBirthday(db, contact.id);
  followContactBirthday(db, contact.id);
  assert.equal(db.prepare('SELECT total_changes() AS n').get().n, before);
  assert.equal(db.prepare('SELECT id FROM reminders WHERE entity_id = ?').get(birthday.calendar_event_id).id, reminder);
});

// --- CardDAV -----------------------------------------------------------------

const BOOK = { url: 'https://nas.example/carddav/book/', displayName: 'Book' };
/** @type {number} */
let accountId;

/** @param {Array<[string, string]>} cards */
async function sync(cards) {
  const client = { fetchVCards: async () => cards.map(([uid, bday]) => ({
    url: `${BOOK.url}${uid}.vcf`,
    data: `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:Card ${uid}\r\n${bday ? `BDAY:${bday}\r\n` : ''}END:VCARD\r\n`,
  })) };
  const result = /** @type {any} */ (await carddav.syncAddressbook(accountId, BOOK.url, client, BOOK));
  assert.equal(result.errors, 0);
}
const cardContact = (/** @type {string} */ uid) => db.prepare('SELECT * FROM contacts WHERE carddav_uid = ?').get(uid);

test('CardDAV: a date the sync writes to the contact reaches the birthday, local edits stay', async () => {
  carddav._mockTestConnection(async () => ({ ok: true, addressbooks: [BOOK] }));
  accountId = /** @type {any} */ (await carddav.addAccount('NAS', 'https://nas.example/carddav/', 'u', 'p')).account.id;
  carddav._mockTestConnection(null);
  db.prepare('UPDATE carddav_addressbook_selection SET enabled = 1 WHERE account_id = ?').run(accountId);

  // Year unknown on the server first: a later year is one the sync does take over.
  await sync([['a', '1604-02-03']]);
  const id = cardContact('a').id;
  await call('POST', '/birthdays/import', { contact_ids: [id] });
  const birthday = rowOf(id);
  assertDate(birthday.id, '2000-02-03', 1);

  await sync([['a', '1980-02-03']]);
  assert.equal(cardContact('a').birthday, '1980-02-03');
  assertDate(birthday.id, '1980-02-03');

  // A changed date does not overwrite a filled contact (unchanged, #1760) ...
  await sync([['a', '1999-09-09']]);
  assertDate(birthday.id, '1980-02-03');
  // ... and a local contact edit stays on both sides through later syncs.
  await call('PUT', `/contacts/${id}`, { birthday: '1985-07-08' });
  await sync([['a', '1999-09-09']]);
  assert.equal(cardContact('a').birthday, '1985-07-08');
  assertDate(birthday.id, '1985-07-08');
});

test('CardDAV: a birthday dated by hand stays, a second sync is a no-op', async () => {
  await sync([['b', '1604-04-05']]);
  const id = cardContact('b').id;
  await call('POST', '/birthdays/import', { contact_ids: [id] });
  const birthday = rowOf(id);
  await call('PUT', `/birthdays/${birthday.id}`, { birth_date: '1970-04-06', year_unknown: false });
  await sync([['b', '1980-04-05']]);
  assertDate(birthday.id, '1970-04-06');
  const before = byId(birthday.id);
  await sync([['b', '1980-04-05']]);
  assert.deepEqual(byId(birthday.id), before);
});

// --- Migration 294 -----------------------------------------------------------

test('migration 294 marks only untouched imports', async (t) => {
  const { default: migration } = await import('../server/migrations/0294.ts');
  const old = openSchemaDb({ upTo: 293 });
  t.after(() => old.close());
  old.exec(`
    INSERT INTO users (id, username, display_name, password_hash, role) VALUES (1,'o','O','x','admin');
    INSERT INTO contacts (id, name, category, birthday, birthday_year_unknown) VALUES
      (1,'Untouched','misc','1980-02-03',0), (2,'Edited','misc','1980-02-03',0),
      (3,'Differs','misc','1980-02-03',0),   (4,'Year','misc','2000-02-03',1),
      (5,'Renamed','misc','1980-02-03',0),   (6,'Noted','misc','1980-02-03',0);
    INSERT INTO birthdays (id, name, birth_date, created_by, contact_id, notes, created_at, updated_at) VALUES
      (1,'Untouched','1980-02-03',1,1,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'),
      (2,'Edited','1980-02-03',1,2,NULL,'2026-01-01T00:00:00Z','2026-01-02T00:00:00Z'),
      (3,'Differs','1980-03-04',1,3,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'),
      (4,'Year','2000-02-03',1,4,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'),
      (5,'Aunt R','1980-02-03',1,5,NULL,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z'),
      (6,'Noted','1980-02-03',1,6,'hi','2026-01-01T00:00:00Z','2026-01-01T00:00:00Z');
  `);
  migrateTo(old, migration.version);
  assert.deepEqual(
    old.prepare('SELECT id FROM birthdays WHERE date_follows_contact = 1 ORDER BY id').all().map((/** @type {any} */ r) => r.id),
    [1],
  );
});
