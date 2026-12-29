/**
 * Test: Anniversaries and other yearly days in Birthdays (#3789)
 * Covers:
 * - Migration 0326 upgrade safety on populated DBs (existing birthdays -> 'birthday',
 *   unique contact link applies to kind='birthday' only)
 * - CRUD validation for kind ('birthday', 'anniversary', 'memorial', 'other')
 * - With/without contact (including a contact that already has a birthday)
 * - Permissions (second member without calendar_edit_others, contacts:none)
 * - Contact deletion (ON DELETE SET NULL keeps yearly day)
 * - Contact import / birthday_id / date_follows_contact ignore non-birthday rows
 * - Leap year Feb 29 & missing year (year_unknown) handling
 * - Calendar events, reminders, dashboard slice, language retitling & ICS feed
 * - Existing birthdays unchanged
 * Run: node --test test/test-yearly-days.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error better-sqlite3-multiple-ciphers ships no type declarations
import Database from 'better-sqlite3-multiple-ciphers';

const dbmod = await import('../server/db.js');
const { MIGRATIONS, migrate } = dbmod;
const { default: birthdaysRouter } = await import('../server/routes/birthdays.js');
const { default: contactsRouter } = await import('../server/routes/contacts.js');
const { default: remindersRouter } = await import('../server/routes/reminders.js');
const { createCalendarApp } = await import('./calendar-app.js');
const birthdaysService = await import('../server/services/birthdays.js');
const { buildBirthdayFeed } = await import('../server/services/birthday-ics.js');
const { birthdaysOverviewSlice } = await import('../server/services/birthdays-slices.ts');

const db = dbmod.get();

const aliceId = Number(db.prepare(
  "INSERT INTO users (username, display_name, password_hash, role) VALUES ('alice', 'Alice', 'x', 'member')",
).run().lastInsertRowid);
const bobId = Number(db.prepare(
  "INSERT INTO users (username, display_name, password_hash, role) VALUES ('bob', 'Bob', 'x', 'member')",
).run().lastInsertRowid);

const { resolvePermissions } = await import('../server/authorize/index.ts');

let actor = { id: aliceId, role: 'member', scopes: null };
const app = await createCalendarApp({
  mount: ['calendar'],
  auth: (req, _res, next) => {
    const perms = resolvePermissions(db, { id: actor.id, role: actor.role, family_role: 'other' });
    req.authUserId = actor.id;
    req.authRole = actor.role;
    req.authScopes = actor.scopes;
    req.sessionModuleAccess = perms.modules;
    req.session = { userId: actor.id, role: actor.role };
    next();
  },
  before: [
    ['/api/v1/birthdays', birthdaysRouter],
    ['/api/v1/contacts', contactsRouter],
    ['/api/v1/reminders', remindersRouter],
  ],
});
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api/v1`;
test.after(() => { server.close(); db.close(); });

/**
 * @param {string} method
 * @param {string} path
 * @param {any} [body]
 * @param {any} [as]
 */
async function api(method, path, body, as = actor) {
  const prev = actor;
  actor = as;
  try {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = res.status === 204 ? null : await res.json();
    return { status: res.status, body: json };
  } finally {
    actor = prev;
  }
}

const CONGRATS_RE = /happy birthday|congratulat|glückwunsch|alles gute|herzlichen|feiert/i;

test('migration 0326 upgrades populated DB, defaults existing birthdays to birthday, and scopes contact uniqueness to birthdays', () => {
  const mem = new Database(':memory:');
  try {
    const before = MIGRATIONS.filter((m) => m.version < 326);
    const upTo = MIGRATIONS.filter((m) => m.version <= 326);
    assert.ok(upTo.length > before.length, 'migration 0326 must exist');

    migrate(mem, before);
    const uid = Number(mem.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('u', 'U', 'x', 'member')").run().lastInsertRowid);
    const cid = Number(mem.prepare("INSERT INTO contacts (name, birthday) VALUES ('Claire', '1990-05-10')").run().lastInsertRowid);
    const bid = Number(mem.prepare("INSERT INTO birthdays (name, birth_date, created_by, contact_id) VALUES ('Claire', '1990-05-10', ?, ?)").run(uid, cid).lastInsertRowid);

    migrate(mem, upTo);
    const existing = mem.prepare('SELECT kind, contact_id FROM birthdays WHERE id = ?').get(bid);
    assert.equal(existing.kind, 'birthday');
    assert.equal(existing.contact_id, cid);

    // Second birthday for same contact must still fail.
    assert.throws(() => {
      mem.prepare("INSERT INTO birthdays (name, birth_date, created_by, contact_id, kind) VALUES ('Dup', '1990-05-10', ?, ?, 'birthday')").run(uid, cid);
    }, /UNIQUE/);

    // Anniversary and memorial for the same contact must succeed.
    mem.prepare("INSERT INTO birthdays (name, birth_date, created_by, contact_id, kind) VALUES ('Wedding', '2016-06-15', ?, ?, 'anniversary')").run(uid, cid);
    mem.prepare("INSERT INTO birthdays (name, birth_date, created_by, contact_id, kind) VALUES ('Grandma', '2020-02-29', ?, ?, 'memorial')").run(uid, cid);

    // Invalid kind rejected by CHECK constraint.
    assert.throws(() => {
      mem.prepare("INSERT INTO birthdays (name, birth_date, created_by, kind) VALUES ('Bad', '2020-01-01', ?, 'party')").run(uid);
    }, /CHECK/);
  } finally {
    mem.close();
  }
});

test('POST /birthdays creates anniversary, memorial, and other yearly days with or without a contact, even when contact already has a birthday', async () => {
  const cRes = await api('POST', '/contacts', { name: 'Sam Taylor', birthday: '1988-04-20' });
  assert.equal(cRes.status, 201, JSON.stringify(cRes.body));
  const contactId = cRes.body.data.id;

  const bRes = await api('POST', '/birthdays', { name: 'Sam Taylor', birth_date: '1988-04-20', contact_id: contactId });
  assert.equal(bRes.status, 201, JSON.stringify(bRes.body));
  assert.equal(bRes.body.data.kind, 'birthday');

  // Anniversary WITH same contact (already has a birthday).
  const aRes = await api('POST', '/birthdays', {
    name: 'Wedding with Sam',
    kind: 'anniversary',
    birth_date: '2016-06-15',
    contact_id: contactId,
    reminder_offset: '1440',
  });
  assert.equal(aRes.status, 201, JSON.stringify(aRes.body));
  assert.equal(aRes.body.data.kind, 'anniversary');
  assert.equal(aRes.body.data.contact_id, contactId);
  assert.equal(aRes.body.data.date_follows_contact, 0);
  assert.equal(aRes.body.data.name_day, null);
  assert.equal(typeof aRes.body.data.next_age, 'number');

  // Memorial WITHOUT contact on Feb 29 (leap day).
  const mRes = await api('POST', '/birthdays', {
    name: 'Grandpa Joe',
    kind: 'memorial',
    birth_date: '2020-02-29',
    reminder_offset: '0',
  });
  assert.equal(mRes.status, 201, JSON.stringify(mRes.body));
  assert.equal(mRes.body.data.kind, 'memorial');
  assert.equal(mRes.body.data.contact_id, null);
  assert.match(mRes.body.data.next_birthday, /-(02-28|02-29)$/);

  // Other WITHOUT year (year_unknown).
  const oRes = await api('POST', '/birthdays', {
    name: 'Day we moved in',
    kind: 'other',
    birth_date: '2021-09-01',
    year_unknown: true,
    reminder_offset: '1440',
  });
  assert.equal(oRes.status, 201, JSON.stringify(oRes.body));
  assert.equal(oRes.body.data.kind, 'other');
  assert.equal(oRes.body.data.next_age, null);
  assert.equal(oRes.body.data.birth_date, '2000-09-01');

  // Invalid kind -> 400.
  const badKind = await api('POST', '/birthdays', { name: 'Bad', kind: 'graduation', birth_date: '2020-05-01' });
  assert.equal(badKind.status, 400);

  // Name day on non-birthday -> 400.
  const badNameDay = await api('POST', '/birthdays', { name: 'Bad', kind: 'anniversary', birth_date: '2020-05-01', name_day: '05-01' });
  assert.equal(badNameDay.status, 400);

  // Second birthday on same contact -> still 409.
  const dupB = await api('POST', '/birthdays', { name: 'Sam 2', kind: 'birthday', birth_date: '1988-04-20', contact_id: contactId });
  assert.equal(dupB.status, 409);

  // The stored event repeats every year and goes to other calendars: no year count, no congratulations.
  const aEv = db.prepare('SELECT title, description, icon FROM calendar_events WHERE id = ?').get(aRes.body.data.calendar_event_id);
  assert.ok(aEv, 'anniversary event must exist');
  assert.equal(aEv.title, 'Anniversary: Wedding with Sam');
  assert.doesNotMatch(aEv.title, CONGRATS_RE);
  assert.doesNotMatch(aEv.description, CONGRATS_RE);
  assert.notEqual(aEv.icon, 'cake');

  const oEv = db.prepare('SELECT title, description, icon FROM calendar_events WHERE id = ?').get(oRes.body.data.calendar_event_id);
  assert.ok(oEv);
  assert.match(oEv.title, /Day we moved in/);
  assert.doesNotMatch(oEv.title, /years?\)/i);
  assert.doesNotMatch(oEv.title, CONGRATS_RE);
  assert.notEqual(oEv.icon, 'cake');

  // Existing birthday event remains unchanged ("Birthday: ...").
  const bEv = db.prepare('SELECT title, icon FROM calendar_events WHERE id = ?').get(bRes.body.data.calendar_event_id);
  assert.equal(bEv.title, 'Birthday: Sam Taylor');
  assert.equal(bEv.icon, 'cake');

  // Calendar API exposes birthday_event_kind.
  const calRes = await api('GET', '/calendar?from=2026-01-01&to=2026-12-31');
  assert.equal(calRes.status, 200);
  const aCal = calRes.body.data.find((/** @type {any} */ e) => e.id === aRes.body.data.calendar_event_id);
  assert.ok(aCal);
  assert.equal(aCal.birthday_event_kind, 'anniversary');
  assert.equal(aCal.birthday_date, '2016-06-15');
  const oCal = calRes.body.data.find((/** @type {any} */ e) => e.id === oRes.body.data.calendar_event_id);
  assert.ok(oCal);
  assert.equal(oCal.birthday_event_kind, 'other');
  assert.equal(oCal.birthday_date, null);

  // Reminder carries the year count and no congratulations.
  const rem = db.prepare("SELECT entity_id, remind_at FROM reminders WHERE entity_type = 'event' AND entity_id = ?").get(aRes.body.data.calendar_event_id);
  assert.ok(rem, 'anniversary reminder must exist');
  const remDay = rem.remind_at.slice(0, 10);
  const upRem = await api('GET', `/reminders/upcoming?from=${encodeURIComponent(`${remDay}T00:00:00Z`)}&to=${encodeURIComponent(`${remDay}T23:59:59Z`)}`);
  assert.equal(upRem.status, 200, JSON.stringify(upRem.body));
  const aRem = upRem.body.data.find((/** @type {any} */ r) => r.entity_id === aRes.body.data.calendar_event_id);
  assert.ok(aRem, 'anniversary reminder appears in /reminders/upcoming');
  assert.match(aRem.entity_title, new RegExp(`\\(${aRes.body.data.next_age} years?\\)`));
  assert.doesNotMatch(aRem.entity_title, CONGRATS_RE);

  // Dashboard slice emits the yearly day with its kind and year count (no name_day row).
  const slice = birthdaysOverviewSlice(db, { userId: aliceId, wall: false }, { now: new Date('2026-06-01T10:00:00Z'), today: '2026-06-01', zone: 'UTC' });
  const dashAnniv = slice.birthdays.filter((x) => x.id === aRes.body.data.id);
  assert.equal(dashAnniv.length, 1);
  assert.equal(dashAnniv[0].kind, 'anniversary');
  assert.equal(dashAnniv[0].next_age, 10);

  // ICS feed includes yearly day with neutral title, no year count, and preserves birthday UID.
  const ics = buildBirthdayFeed(db, new Date('2026-06-01T00:00:00Z'));
  assert.match(ics, new RegExp(`UID:birthday-${bRes.body.data.id}@yuvomi`));
  assert.match(ics, new RegExp(`UID:anniversary-${aRes.body.data.id}@yuvomi`));
  assert.match(ics, /SUMMARY:Anniversary: Wedding with Sam\r\n/);
  assert.doesNotMatch(ics, /Wedding with Sam \(\d+ years?\)/);
  assert.match(ics, /UID:memorial-/);
  assert.match(ics, /RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1/);
});

test('a yearly day names the people it matters to, and changing the kind keeps them', async () => {
  const me = Number(db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get().id);
  const made = await api('POST', '/birthdays', { name: 'Day we moved in', kind: 'other', birth_date: '2019-03-01', person_ids: [me] });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.deepEqual([made.body.data.kind, made.body.data.person_ids], ['other', [me]]);
  const assigned = () => db.prepare('SELECT user_id FROM event_assignments WHERE event_id = (SELECT calendar_event_id FROM birthdays WHERE id = ?)').all(made.body.data.id).map((/** @type {any} */ r) => r.user_id);
  assert.deepEqual(assigned(), [me]);
  const changed = await api('PUT', `/birthdays/${made.body.data.id}`, { kind: 'memorial' });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.deepEqual([changed.body.data.kind, changed.body.data.person_ids], ['memorial', [me]]);
  assert.deepEqual(assigned(), [me]);
  const unknown = await api('PUT', `/birthdays/${made.body.data.id}`, { kind: 'party' });
  assert.deepEqual([unknown.status, unknown.body.reason], [400, 'validation']);
});

test('non-birthday yearly day does not mark contact as having a birthday, follow birth date, or block import', async () => {
  const cRes = await api('POST', '/contacts', { name: 'Elena', birthday: '1992-07-07' });
  assert.equal(cRes.status, 201);
  const contactId = cRes.body.data.id;

  const aRes = await api('POST', '/birthdays', {
    name: 'Elena',
    kind: 'anniversary',
    birth_date: '2018-08-08',
    contact_id: contactId,
  });
  assert.equal(aRes.status, 201);

  // Contact detail must NOT treat the anniversary as its birthday_id.
  const cGet = await api('GET', `/contacts/${contactId}`);
  assert.equal(cGet.status, 200);
  assert.equal(cGet.body.data.birthday_id, null);

  // Import candidates must NOT mark Elena as already_imported.
  const cand = await api('GET', '/birthdays/import/candidates');
  assert.equal(cand.status, 200);
  const elena = cand.body.data.withBirthday.find((/** @type {any} */ c) => c.id === contactId);
  assert.ok(elena);
  assert.equal(elena.already_imported, false);

  // Contact's birthday can still be imported alongside the anniversary.
  const imp = await api('POST', '/birthdays/import', { contact_ids: [contactId] });
  assert.equal(imp.status, 201);
  assert.equal(imp.body.data.imported, 1);

  // Updating contact's birthday updates ONLY the birthday row, not the anniversary.
  const upd = await api('PUT', `/contacts/${contactId}`, { birthday: '1992-07-09' });
  assert.equal(upd.status, 200);
  const annivAfter = db.prepare('SELECT birth_date FROM birthdays WHERE id = ?').get(aRes.body.data.id);
  assert.equal(annivAfter.birth_date, '2018-08-08');

  // Deleting the contact keeps the yearly day with contact_id = NULL.
  const del = await api('DELETE', `/contacts/${contactId}`);
  assert.equal(del.status, 204);
  const annivOrphan = db.prepare('SELECT contact_id, kind FROM birthdays WHERE id = ?').get(aRes.body.data.id);
  assert.equal(annivOrphan.contact_id, null);
  assert.equal(annivOrphan.kind, 'anniversary');
});

test('PUT /birthdays/:id enforces permissions, member birthday guard, contact uniqueness on kind switch, and clears name_day', async () => {
  const cRes = await api('POST', '/contacts', { name: 'Noah' });
  const contactId = cRes.body.data.id;

  const bRes = await api('POST', '/birthdays', {
    name: 'Noah',
    kind: 'birthday',
    birth_date: '1990-03-03',
    name_day: '05-05',
    contact_id: contactId,
    reminder_offset: '1440',
  });
  assert.equal(bRes.status, 201);
  assert.ok(bRes.body.data.name_day_calendar_event_id);

  // Second member without calendar_edit_others cannot edit or delete Alice's anniversary.
  db.prepare(`
    INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'capability', 'calendar_edit_others', 'none')
    ON CONFLICT(subject_type, subject_id, resource_type, resource_key) DO UPDATE SET access = 'none'
  `).run(String(bobId));
  const aRes = await api('POST', '/birthdays', {
    name: 'Alice Only',
    kind: 'anniversary',
    birth_date: '2019-04-04',
    contact_id: contactId,
  });
  assert.equal(aRes.status, 201);
  const bobPut = await api('PUT', `/birthdays/${aRes.body.data.id}`, { notes: 'hacked' }, { id: bobId, role: 'member', scopes: null });
  assert.equal(bobPut.status, 403);
  const bobDel = await api('DELETE', `/birthdays/${aRes.body.data.id}`, undefined, { id: bobId, role: 'member', scopes: null });
  assert.equal(bobDel.status, 403);

  // Member without contacts read access cannot link a non-birthday yearly day to a contact.
  const noContactsId = Number(db.prepare(
    "INSERT INTO users (username, display_name, password_hash, role) VALUES ('carol', 'Carol', 'x', 'member')",
  ).run().lastInsertRowid);
  db.prepare(`
    INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'module', 'contacts', 'none')
  `).run(String(noContactsId));
  const noContacts = await api('POST', '/birthdays', {
    name: 'Blocked link',
    kind: 'other',
    birth_date: '2020-10-10',
    contact_id: contactId,
  }, { id: noContactsId, role: 'member', scopes: null });
  assert.equal(noContacts.status, 403);

  // Switching anniversary -> birthday on a contact that already has a birthday -> 409.
  const switchDup = await api('PUT', `/birthdays/${aRes.body.data.id}`, { kind: 'birthday' });
  assert.equal(switchDup.status, 409);

  // Switching birthday -> anniversary clears name_day and removes its calendar event.
  const oldNdEvId = bRes.body.data.name_day_calendar_event_id;
  const switched = await api('PUT', `/birthdays/${bRes.body.data.id}`, { kind: 'anniversary' });
  assert.equal(switched.status, 200);
  assert.equal(switched.body.data.kind, 'anniversary');
  assert.equal(switched.body.data.name_day, null);
  assert.equal(switched.body.data.name_day_calendar_event_id, null);
  assert.equal(db.prepare('SELECT id FROM calendar_events WHERE id = ?').get(oldNdEvId), undefined);

  // Member profile birthday cannot change kind away from birthday.
  const memberB = db.prepare(
    "INSERT INTO birthdays (name, birth_date, created_by, family_user_id, kind) VALUES ('Bob', '1991-01-01', ?, ?, 'birthday')",
  ).run(bobId, bobId).lastInsertRowid;
  const memSwitch = await api('PUT', `/birthdays/${memberB}`, { kind: 'anniversary' }, { id: bobId, role: 'member', scopes: null });
  assert.equal(memSwitch.status, 400);
});

test('retitleBirthdayEvents puts non-birthday titles into the household language, without a count', () => {
  const rowId = Number(db.prepare(
    "INSERT INTO birthdays (name, birth_date, created_by, kind, reminder_offset) VALUES ('First Home', '2016-11-11', ?, 'other', '1440')",
  ).run(aliceId).lastInsertRowid);
  const row = db.prepare('SELECT * FROM birthdays WHERE id = ?').get(rowId);
  const synced = birthdaysService.syncBirthdayArtifacts(db, row, new Date('2026-01-10T12:00:00Z'));

  db.prepare("INSERT INTO sync_config (key, value) VALUES ('language', 'de') ON CONFLICT(key) DO UPDATE SET value = 'de'").run();
  try {
    birthdaysService.retitleBirthdayEvents(db);
    const ev = db.prepare('SELECT title, description FROM calendar_events WHERE id = ?').get(synced.calendar_event_id);
    assert.match(ev.title, /First Home/);
    assert.doesNotMatch(ev.title, /Jahre/);
    assert.doesNotMatch(ev.title, CONGRATS_RE);
    assert.doesNotMatch(ev.description, CONGRATS_RE);
  } finally {
    db.prepare("DELETE FROM sync_config WHERE key = 'language'").run();
  }
});

test('a mirrored entry changes its icon with its kind, without a push for the icon alone', async () => {
  const made = await api('POST', '/birthdays', { name: 'Joe', birth_date: '1950-03-04' });
  const id = made.body.data.id;
  const eventOf = () => db.prepare('SELECT e.id, e.icon, e.title, e.outbound_dirty FROM calendar_events e JOIN birthdays b ON b.calendar_event_id = e.id WHERE b.id = ?').get(id);
  db.prepare("UPDATE calendar_events SET external_source = 'google', external_calendar_id = 'cal-1' WHERE id = ?").run(eventOf().id);
  assert.equal(eventOf().icon, 'cake');
  assert.equal((await api('PUT', `/birthdays/${id}`, { kind: 'memorial' })).status, 200);
  const memorial = eventOf().icon;
  assert.notEqual(memorial, 'cake', 'no cake on a memorial day');
  db.prepare("UPDATE calendar_events SET icon = 'cake', outbound_dirty = 0 WHERE id = ?").run(eventOf().id);
  await api('GET', '/birthdays');
  assert.deepEqual([eventOf().icon, eventOf().outbound_dirty], [memorial, 0], 'the icon stays in Yuvomi');
});

test('the count of years takes the plural form of the household language', async () => {
  const { translateCount } = await import('../server/utils/i18n.js');
  const say = (/** @type {string} */ locale, /** @type {number} */ count) => translateCount(locale, 'birthdays.memorialCalendarEventTitleYears', { name: 'X', count }).replace(/^.*\((.*)\)$/, '$1');
  assert.deepEqual([1, 2, 5, 21].map((n) => say('ru', n)), ['1 год', '2 года', '5 лет', '21 год']);
  assert.deepEqual([1, 2, 5].map((n) => say('cs', n)), ['1 rok', '2 roky', '5 let']);
  assert.deepEqual([1, 22, 25].map((n) => say('pl', n)), ['1 rok', '22 lata', '25 lat']);
  assert.deepEqual([1, 2].map((n) => say('de', n)), ['1 Jahr', '2 Jahre']);
});

test('a reminder counts the years of the day it is for, also across New Year and in the household zone', () => {
  const add = db.prepare(
    "INSERT INTO birthdays (name, birth_date, year_unknown, created_by, kind, reminder_offset) VALUES (?, ?, ?, ?, ?, '1440')",
  );
  /** @param {string} name @param {string} date @param {string} kind @param {number} [unknown] */
  const eventOf = (name, date, kind, unknown = 0) => {
    const id = Number(add.run(name, date, unknown, aliceId, kind).lastInsertRowid);
    return birthdaysService.syncBirthdayArtifacts(
      db, db.prepare('SELECT * FROM birthdays WHERE id = ?').get(id), new Date('2026-01-10T12:00:00Z'),
    ).calendar_event_id;
  };
  const newYear = eventOf('Moved in', '2016-01-01', 'anniversary');
  const noYear = eventOf('Met', '2000-01-01', 'anniversary', 1);
  const birthday = eventOf('Zoe', '2016-01-01', 'birthday');
  /** @param {number} id @param {string} at @param {string} [type] @param {number} [owner] */
  const title = (id, at, type = 'event', owner = aliceId) => birthdaysService.withYearlyDayCounts(
    db, [{ entity_type: type, entity_id: id, remind_at: at, entity_title: 'stored', created_by: owner, assigned_from: null }],
  )[0].entity_title;

  assert.equal(title(newYear, '2026-12-31T12:00:00.000Z'), 'Anniversary: Moved in (11 years)');
  assert.equal(title(newYear, '2027-01-01T12:00:00.000Z'), 'Anniversary: Moved in (11 years)');
  assert.equal(title(newYear, '2027-01-02T12:00:00.000Z'), 'Anniversary: Moved in (12 years)');
  assert.equal(title(newYear, '2015-12-31T12:00:00.000Z'), 'Anniversary: Moved in');
  // A lead of a year or more: the reminder of 2026 is for the day in 2027 (#4107).
  const wedding = eventOf('Wedding', '2016-06-15', 'anniversary');
  const lead = (/** @type {number} */ amount, /** @type {string} */ unit) => db.prepare("UPDATE birthdays SET reminder_offset = 'custom', reminder_custom_amount = ?, reminder_custom_unit = ? WHERE calendar_event_id = ?").run(amount, unit, wedding);
  lead(365, 'days');
  assert.equal(title(wedding, '2026-06-15T12:00:00.000Z'), 'Anniversary: Wedding (11 years)');
  assert.equal(title(wedding, '2026-06-08T12:00:00.000Z'), 'Anniversary: Wedding (10 years)', 'a reminder somebody set in the calendar, a week before');
  assert.equal(title(wedding, '2026-06-15T09:00:00.000Z', 'event', aliceId + 1), 'Anniversary: Wedding (10 years)', 'another member, on the day itself');
  lead(60, 'weeks');
  assert.equal(title(wedding, '2026-04-21T12:00:00.000Z'), 'Anniversary: Wedding (11 years)');
  assert.equal(title(noYear, '2026-12-31T12:00:00.000Z'), 'stored');
  assert.equal(title(birthday, '2026-12-31T12:00:00.000Z'), 'stored');
  // Another kind of reminder that happens to carry the same number is left alone.
  assert.equal(title(newYear, '2026-12-31T12:00:00.000Z', 'task'), 'stored');

  // 11:00 UTC on 1 January is already the 2nd in Kiritimati: the day is over there.
  db.prepare("INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'Pacific/Kiritimati') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
  try {
    assert.equal(title(newYear, '2027-01-01T11:00:00.000Z'), 'Anniversary: Moved in (12 years)');
  } finally {
    db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
  }
});

test('the push message of a yearly day names its years', async () => {
  const { processDueNotifications } = await import('../server/services/notifications.js');
  const id = Number(db.prepare(
    "INSERT INTO birthdays (name, birth_date, created_by, kind, reminder_offset) VALUES ('Grandpa', '2016-03-05', ?, 'memorial', '0')",
  ).run(aliceId).lastInsertRowid);
  const synced = birthdaysService.syncBirthdayArtifacts(
    db, db.prepare('SELECT * FROM birthdays WHERE id = ?').get(id), new Date('2026-03-01T12:00:00Z'),
  );
  db.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    SELECT 'event', ?, '2026-03-05T12:00:00.000Z', ?
     WHERE NOT EXISTS (SELECT 1 FROM reminders WHERE entity_type = 'event' AND entity_id = ?)
  `).run(synced.calendar_event_id, aliceId, synced.calendar_event_id);
  db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, 'https://push.invalid/1', 'k', 'a')").run(aliceId);
  /** @type {string[]} */
  const bodies = [];
  await processDueNotifications(db, {
    now: new Date('2026-03-05T12:01:00Z'),
    pushService: /** @type {any} */ ({
      sendPushToUser: async (/** @type {any} */ _db, /** @type {number} */ _userId, /** @type {any} */ payload) => {
        bodies.push(payload.body);
        return 1;
      },
    }),
  });
  assert.ok(bodies.includes('Memorial day: Grandpa (10 years)'), JSON.stringify(bodies));
});
