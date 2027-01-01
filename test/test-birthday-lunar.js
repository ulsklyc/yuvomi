/**
 * Test: Lunare Geburtstage (农历, #2759)
 * Zweck: Ende-zu-Ende über den echten Birthdays-Router - POST/PUT nehmen
 *        `is_lunar`+`lunar_month`/`lunar_day`/`lunar_leap` an, leiten daraus
 *        `birth_date`/`year_unknown` her (kein Geburtsjahr, kein erfundenes
 *        Alter), beschraenken das Feld auf `kind: 'birthday'`, und der
 *        Kalendertermin/die Erinnerung folgen der naechsten Wiederkehr statt
 *        einer festen jaehrlichen RRULE (die Umrechnung selbst ist in
 *        test-lunar-calendar.js gegen dokumentierte Referenzdaten gehaertet).
 * Ausführen: node --test test/test-birthday-lunar.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const dbmod = await import('../server/db.js');
const { default: birthdaysRouter } = await import('../server/routes/birthdays.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const { occurrenceDate, syncBirthdayArtifacts } = await import('../server/services/birthdays.js');
const { lunarToGregorian } = await import('../public/shared/lunar-calendar.ts');
const { todayKey } = await import('../server/utils/timezone.js');
const db = dbmod.get();

const USER = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('u','U','x','member')`).run().lastInsertRowid;

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use((req, _res, next) => {
  req.authUserId = USER;
  req.authRole = 'member';
  req.session = { userId: USER, role: 'member' };
  next();
});
app.use('/api/v1/birthdays', birthdaysRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}/api/v1/birthdays`)));
test.after(() => server.close());

async function call(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 204/leer */ }
  return { status: res.status, body: json };
}

test('POST /: a lunar birthday derives its next occurrence, has no year and no age', async () => {
  const r = await call('POST', '/', { name: '小明', is_lunar: true, lunar_month: 7, lunar_day: 9 });
  assert.equal(r.status, 201);
  const bd = r.body.data;
  assert.equal(bd.is_lunar, 1);
  assert.equal(bd.year_unknown, 1);
  assert.equal(bd.next_age, null);
  const expected = occurrenceDate({ is_lunar: 1, lunar_month: 7, lunar_day: 9, lunar_leap: 0 }, todayKey(null));
  assert.equal(bd.next_birthday, expected);
  // The calendar event it synced carries no yearly RRULE (#2759): the
  // Gregorian date shifts every year, so it is rolled forward by the next
  // sync instead of repeating a fixed month/day.
  const row = db.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(bd.id);
  const ev = db.prepare('SELECT start_datetime, recurrence_rule FROM calendar_events WHERE id = ?').get(row.calendar_event_id);
  assert.equal(ev.start_datetime, expected);
  assert.equal(ev.recurrence_rule, null);
});

test('POST /: a leap-month birthday falls back to the regular month in a year without it', async () => {
  // 2024 has no leap second month (闰二月); see test-lunar-calendar.js.
  const r = await call('POST', '/', { name: '闰二月生', is_lunar: true, lunar_month: 2, lunar_day: 15, lunar_leap: true });
  assert.equal(r.status, 201);
  const fallback = lunarToGregorian(2024, { month: 2, day: 15, leap: true });
  const regular = lunarToGregorian(2024, { month: 2, day: 15, leap: false });
  assert.equal(fallback, regular);
});

test('POST /: out-of-range lunar month/day → 400, no record', async () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM birthdays').get().n;
  const badMonth = await call('POST', '/', { name: 'x', is_lunar: true, lunar_month: 13, lunar_day: 1 });
  assert.equal(badMonth.status, 400);
  const badDay = await call('POST', '/', { name: 'x', is_lunar: true, lunar_month: 1, lunar_day: 31 });
  assert.equal(badDay.status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM birthdays').get().n, before);
});

test('POST /: lunar date is only supported for birthdays, not other yearly day kinds', async () => {
  const r = await call('POST', '/', { name: 'Jahrestag', kind: 'anniversary', is_lunar: true, lunar_month: 1, lunar_day: 1 });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /only supported for birthdays/);
});

test('PUT /:id: switching a Gregorian birthday to lunar derives birth_date/year_unknown and drops the recurrence rule', async () => {
  const created = await call('POST', '/', { name: 'Umschalter', birth_date: '1990-07-20' });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  const before = db.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(id);
  const beforeEvent = db.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?').get(before.calendar_event_id);
  assert.equal(beforeEvent.recurrence_rule, 'FREQ=YEARLY;INTERVAL=1');

  const r = await call('PUT', `/${id}`, { is_lunar: true, lunar_month: 4, lunar_day: 20 });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.is_lunar, 1);
  assert.equal(r.body.data.year_unknown, 1);
  assert.equal(r.body.data.next_age, null);

  const after = db.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(id);
  const afterEvent = db.prepare('SELECT recurrence_rule, start_datetime FROM calendar_events WHERE id = ?').get(after.calendar_event_id);
  assert.equal(afterEvent.recurrence_rule, null);
  assert.equal(afterEvent.start_datetime, occurrenceDate({ is_lunar: 1, lunar_month: 4, lunar_day: 20, lunar_leap: 0 }, todayKey(null)));
});

test('PUT /:id: switching a lunar birthday back to Gregorian with a real year restores the yearly recurrence', async () => {
  const created = await call('POST', '/', { name: 'Zurueck', is_lunar: true, lunar_month: 5, lunar_day: 5 });
  const id = created.body.data.id;

  const r = await call('PUT', `/${id}`, { is_lunar: false, birth_date: '1985-03-03', year_unknown: false });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.is_lunar, 0);
  assert.equal(r.body.data.year_unknown, 0);
  assert.equal(r.body.data.birth_date, '1985-03-03');
  assert.equal(r.body.data.next_birthday.slice(5), '03-03');
  assert.ok(r.body.data.next_age > 0);

  const row = db.prepare('SELECT lunar_month, lunar_day, lunar_leap, calendar_event_id FROM birthdays WHERE id = ?').get(id);
  assert.equal(row.lunar_month, null);
  assert.equal(row.lunar_day, null);
  assert.equal(row.lunar_leap, 0);
  const ev = db.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?').get(row.calendar_event_id);
  assert.equal(ev.recurrence_rule, 'FREQ=YEARLY;INTERVAL=1');
});

test('PUT /:id: leaving is_lunar out keeps the stored lunar date and only resyncs it forward in time', async () => {
  const created = await call('POST', '/', { name: 'Unveraendert', is_lunar: true, lunar_month: 9, lunar_day: 9 });
  const id = created.body.data.id;
  const r = await call('PUT', `/${id}`, { notes: 'Lieblingsessen: Mondkuchen' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.is_lunar, 1);
  const row = db.prepare('SELECT lunar_month, lunar_day FROM birthdays WHERE id = ?').get(id);
  assert.equal(row.lunar_month, 9);
  assert.equal(row.lunar_day, 9);
});

test('changing kind away from birthday turns an existing lunar date off', async () => {
  const created = await call('POST', '/', { name: 'Art wechselt', is_lunar: true, lunar_month: 6, lunar_day: 6 });
  const id = created.body.data.id;
  const r = await call('PUT', `/${id}`, { kind: 'memorial' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.is_lunar, 0);
  const row = db.prepare('SELECT lunar_month, lunar_day FROM birthdays WHERE id = ?').get(id);
  assert.equal(row.lunar_month, null);
  assert.equal(row.lunar_day, null);
});

test('GET /: resyncs a lunar birthday whose stored occurrence has already passed', async () => {
  const created = await call('POST', '/', { name: 'Veraltet', is_lunar: true, lunar_month: 1, lunar_day: 1 });
  const id = created.body.data.id;
  const row = db.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(id);
  // Force a stale (already past) start_datetime, as if the sync had not run in a while.
  db.prepare('UPDATE calendar_events SET start_datetime = ? WHERE id = ?').run('2000-01-01', row.calendar_event_id);
  syncBirthdayArtifacts(db, db.prepare('SELECT * FROM birthdays WHERE id = ?').get(id));
  const ev = db.prepare('SELECT start_datetime FROM calendar_events WHERE id = ?').get(row.calendar_event_id);
  assert.ok(ev.start_datetime >= todayKey(null), `expected a future occurrence, got ${ev.start_datetime}`);
});
