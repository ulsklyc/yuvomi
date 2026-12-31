/**
 * Test: Geburtstags-Routen (Härtung, Coverage-Track)
 * Zweck: End-to-End über den echten Birthdays-Router - härtet die bislang
 *        ungetestete Route-Schicht ab (Sync/Reminder-Logik in
 *        server/services/birthdays.js ist separat getestet; hier geht es um die
 *        ROUTE-Schicht). Fokus: Validierung (400: Name/Datum/Notizen/Foto-Data-URL),
 *        Nicht-gefunden (404), Foto-Data-URL-Regeln (Regex + Größenlimit),
 *        partielle COALESCE-Updates, limit-Clamp bei /upcoming, GET-Seiteneffekt
 *        (syncAllBirthdayReminders materialisiert calendar_events), Löschung mit
 *        Artefakt-Aufräumen (calendar_events + reminders), /meta/options.
 *
 *        EINE Ausnahme vom Route-Fokus steht am Dateiende: der Erinnerungs-
 *        zeitpunkt aus `syncBirthdayReminder` muss der Haushaltszone folgen, und
 *        das lässt sich über die Route nicht prüfen - sie reicht `new Date()`
 *        weiter, der Test braucht aber einen festen Zeitpunkt. Er ruft den
 *        Service deshalb direkt.
 *
 *        Systemuhr: die Handler rufen den Service mit Default `from = new Date()`.
 *        Um nicht an die Uhr zu koppeln, werden taktunabhängige Invarianten
 *        geprüft (next_birthday endet auf der Geburts-MM-DD), Sortierung über
 *        einen Gleichstand-Tiebreak (gleiche MM-DD → Name) und Cross-Checks
 *        (/upcoming = erste N von /) belegt; days_until/next_age werden gegen die
 *        importierten Service-Helfer als Orakel geprüft.
 * Ausführen: node --test test/test-birthdays-routes.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';
// Die Uhr steht still, statt vom Rechner geerbt zu werden. Nötig, weil diese
// Datei zwei Uhren nebeneinander liest: die Routen den Haushaltstag
// (`todayKey(database)`), die Orakel in Zeile 126-127 den Serverstichtag über
// den Default-Parameter der Service-Helfer (`todayKey(null)`). Laufen beide auf
// derselben Zone, kann zwischen ihnen nichts driften.
//
// Gesetzt wird die MASCHINEN-Zone, nicht `sync_config.household_timezone`: die
// Einstellung ist optional, und ohne sie fällt `householdTimeZone(db)` auf
// `serverTimeZone()` zurück. Das ist der Zweig, auf dem jede Installation ohne
// gesetzte Zone sitzt, und genau den soll diese Suite fahren. Ein Eintrag in
// `sync_config` nähme ihr den Auslieferungszustand.
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

const dbmod = await import('../server/db.js');
const { default: birthdaysRouter } = await import('../server/routes/birthdays.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');

const {
  daysUntilBirthday,
  BIRTHDAY_COLOR,
  deleteBirthdayArtifacts,
  hydrateBirthday,
  nextBirthdayAge,
  syncBirthdayArtifacts,
} = await import('../server/services/birthdays.js');
const { todayKey } = await import('../server/utils/timezone.js');
const db = dbmod.get();

const USER = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('u','U','x','member')`).run().lastInsertRowid;

let actor = { id: USER, role: 'member' };
const app = express();
app.use(express.json({ limit: '12mb' }));
app.use((req, _res, next) => {
  req.authUserId = actor.id;
  req.authRole = actor.role;
  req.session = { userId: actor.id, role: actor.role };
  next();
});
app.use('/api/v1/birthdays', birthdaysRouter);
// The central error handler of the app: validateRequest() hands its 400 on to it (#2810).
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

const VALID_PHOTO = 'data:image/png;base64,iVBORw0KGgo=';

/**
 * A 400 that names `field`: since #2810 the schema of the operation refuses
 * what it describes before the handler (`reason: 'validation'`, `fields`), the
 * handler still refuses the rest with its own sentence.
 * @param {{ body: any }} r
 * @param {string} field
 * @param {RegExp} handlerSentence
 * @param {string} [note]
 */
function assertNamesField(r, field, handlerSentence, note) {
  if (r.body?.reason === 'validation') {
    assert.ok(r.body.fields.some((/** @type {{ path: string }} */ f) => f.path === `body/${field}`), `${note ?? field}: ${JSON.stringify(r.body.fields)}`);
  } else {
    assert.match(r.body.error, handlerSentence, note);
  }
}

// --------------------------------------------------------------------------
// POST / (Validierung + Anlegen + Artefakt-Sync)
// --------------------------------------------------------------------------
test('POST /: fehlender Name → 400', async () => {
  const r = await call('POST', '/', { birth_date: '1990-01-01' });
  assert.equal(r.status, 400);
  assertNamesField(r, 'name', /Name/);
});

test('POST /: fehlendes/ungültiges Geburtsdatum → 400', async () => {
  const missing = await call('POST', '/', { name: 'Ohne Datum' });
  assert.equal(missing.status, 400);
  const bad = await call('POST', '/', { name: 'Schlechtes Datum', birth_date: '01.01.1990' });
  assert.equal(bad.status, 400);
  assertNamesField(bad, 'birth_date', /Birth date/);
});

test('POST /: ungültige Foto-Data-URL → 400', async () => {
  const r = await call('POST', '/', { name: 'Foto', birth_date: '1990-01-01', photo_data: 'https://example.com/x.png' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /valid image data URL/);
});

test('POST /: zu großes Foto → 400 (Größenlimit vor Regex)', async () => {
  const huge = 'data:image/png;base64,' + 'A'.repeat(7_000_000); // > MAX_PHOTO_LENGTH
  const r = await call('POST', '/', { name: 'Riesig', birth_date: '1990-01-01', photo_data: huge });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /too large/);
});

test('POST /: legt Geburtstag an; created_by, Hydration, Foto, Kalender-Artefakt + Reminder', async () => {
  const r = await call('POST', '/', { name: 'Lena', birth_date: '1990-07-20', notes: 'Lieblingskuchen', photo_data: VALID_PHOTO });
  assert.equal(r.status, 201);
  const bd = r.body.data;
  assert.equal(bd.created_by, USER);
  assert.equal(bd.photo_data, VALID_PHOTO);
  // Taktunabhängig: nächster Geburtstag endet auf der Geburts-MM-DD.
  assert.equal(bd.next_birthday.slice(5), '07-20');
  // Orakel-Vergleich gegen die Service-Helfer (gleicher Kalendertag).
  assert.equal(bd.days_until, daysUntilBirthday('1990-07-20'));
  assert.equal(bd.next_age, nextBirthdayAge('1990-07-20'));
  // Default-Reminder (offset null) → syncBirthdayArtifacts hat Kalender-Event + Reminder erzeugt.
  const row = db.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(bd.id);
  assert.ok(row.calendar_event_id, 'calendar_event_id gesetzt');
  const ev = db.prepare('SELECT title, recurrence_rule, all_day FROM calendar_events WHERE id = ?').get(row.calendar_event_id);
  assert.equal(ev.title, 'Birthday: Lena');
  assert.equal(ev.recurrence_rule, 'FREQ=YEARLY;INTERVAL=1');
  assert.equal(ev.all_day, 1);
  const rem = db.prepare(`SELECT COUNT(*) AS n FROM reminders WHERE entity_type='event' AND entity_id=?`).get(row.calendar_event_id);
  assert.equal(rem.n, 1);
});

test('POST /: stores an optional name day without an invented year', async () => {
  const r = await call('POST', '/', {
    name: 'Mila',
    birth_date: '1990-07-20',
    name_day: '05-24',
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.name_day, '05-24');
  assert.equal(r.body.data.next_name_day.slice(5), '05-24');
  assert.equal(Number.isInteger(r.body.data.name_day_days_until), true);
});

test('POST /: rejects non-canonical and impossible name days', async () => {
  for (const nameDay of ['24-05', '2026-05-24', '2-03', '02-30', '13-01', '00-10']) {
    const r = await call('POST', '/', {
      name: `Ungültig ${nameDay}`,
      birth_date: '1990-07-20',
      name_day: nameDay,
    });
    assert.equal(r.status, 400, `${nameDay} must be rejected`);
    assertNamesField(r, 'name_day', /Name day/, nameDay);
  }
});

test('POST /: accepts 29 February as a name day', async () => {
  const r = await call('POST', '/', {
    name: 'Leap',
    birth_date: '1992-02-29',
    name_day: '02-29',
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.name_day, '02-29');
});

test('POST /: reminder_offset "" (keine Benachrichtigung) → kein Kalender-Event', async () => {
  const r = await call('POST', '/', { name: 'Stumm', birth_date: '1985-03-03', reminder_offset: '' });
  assert.equal(r.status, 201);
  const row = db.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(r.body.data.id);
  assert.equal(row.calendar_event_id, null);
});

test('POST /: zu lange Notizen → 400 (kein Datensatz)', async () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM birthdays').get().n;
  const r = await call('POST', '/', { name: 'X', birth_date: '1990-01-01', notes: 'a'.repeat(5001) });
  assert.equal(r.status, 400);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM birthdays').get().n, before);
});

// --------------------------------------------------------------------------
// Erinnerung: reminder_offset / reminder_custom_amount / reminder_custom_unit
//
// Bis hierher schrieben POST und PUT die drei Felder ungeprueft. Die Regeln
// stehen an `validateReminder()` in server/routes/birthdays.js; hier zaehlt,
// dass sie an der ROUTE greifen und dass gespeicherte Altwerte (Editor bis
// v1.6.5: '15', '60', '20160'; die API nahm jeden Wert) ein PUT nicht sperren.
// --------------------------------------------------------------------------
const reminderRow = (id) => ({ ...db.prepare(
  'SELECT reminder_offset, reminder_custom_amount, reminder_custom_unit FROM birthdays WHERE id = ?',
).get(id) });

test('POST /: ungueltige Erinnerung → 400 mit Feldname, kein Datensatz', async () => {
  /** @type {Array<[Record<string, unknown>, RegExp, string]>} */
  const cases = [
    [{ reminder_offset: -60 }, /Reminder must be/, 'reminder_offset'],
    [{ reminder_offset: '-60' }, /Reminder must be/, 'reminder_offset'],
    [{ reminder_offset: 1.5 }, /Reminder must be/, 'reminder_offset'],
    [{ reminder_offset: '1440.5' }, /Reminder must be/, 'reminder_offset'],
    [{ reminder_offset: 'morgen' }, /Reminder must be/, 'reminder_offset'],
    [{ reminder_offset: true }, /Reminder must be/, 'reminder_offset'],
    [{ reminder_offset: 999 * 10080 + 1 }, /Reminder must be/, 'reminder_offset'],
    [{ reminder_offset: 'custom', reminder_custom_amount: 0 }, /Custom reminder amount/, 'reminder_custom_amount'],
    [{ reminder_offset: 'custom', reminder_custom_amount: 1000 }, /Custom reminder amount/, 'reminder_custom_amount'],
    [{ reminder_offset: 'custom', reminder_custom_amount: 2.5 }, /Custom reminder amount/, 'reminder_custom_amount'],
    [{ reminder_offset: 'custom', reminder_custom_amount: '-3' }, /Custom reminder amount/, 'reminder_custom_amount'],
    [{ reminder_offset: 'custom', reminder_custom_amount: 'drei' }, /Custom reminder amount/, 'reminder_custom_amount'],
    [{ reminder_offset: 'custom', reminder_custom_unit: 'months' }, /Custom reminder unit/, 'reminder_custom_unit'],
    [{ reminder_offset: 'custom', reminder_custom_unit: 7 }, /Custom reminder unit/, 'reminder_custom_unit'],
  ];
  const before = db.prepare('SELECT COUNT(*) AS n FROM birthdays').get().n;
  for (const [fields, message, field] of cases) {
    const r = await call('POST', '/', { name: 'Falsch', birth_date: '1990-01-01', ...fields });
    assert.equal(r.status, 400, `${JSON.stringify(fields)} muss abgewiesen werden`);
    assertNamesField(r, field, message, JSON.stringify(fields));
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM birthdays').get().n, before);
});

test('POST /: gueltige Erinnerungen werden angenommen und kanonisch gespeichert', async () => {
  const none = { reminder_custom_amount: null, reminder_custom_unit: null };
  const cases = [
    [{ reminder_offset: '' }, { reminder_offset: '', ...none }],
    [{ reminder_offset: null }, { reminder_offset: null, ...none }],
    [{ reminder_offset: '0' }, { reminder_offset: '0', ...none }],
    [{ reminder_offset: 1440 }, { reminder_offset: '1440', ...none }],
    // Die Werte, die der Editor bis v1.6.5 anbot, sind auch neu gueltig.
    [{ reminder_offset: '20160' }, { reminder_offset: '20160', ...none }],
    [{ reminder_offset: String(999 * 10080) }, { reminder_offset: String(999 * 10080), ...none }],
    // So schickt der Editor es: Zahlenfeld und Auswahl als Text.
    [{ reminder_offset: 'custom', reminder_custom_amount: '3', reminder_custom_unit: 'weeks' },
      { reminder_offset: 'custom', reminder_custom_amount: 3, reminder_custom_unit: 'weeks' }],
    [{ reminder_offset: 'custom', reminder_custom_amount: 999, reminder_custom_unit: 'minutes' },
      { reminder_offset: 'custom', reminder_custom_amount: 999, reminder_custom_unit: 'minutes' }],
    // Leeres Zahlenfeld heisst „nicht gesetzt", der Server rechnet mit 1.
    [{ reminder_offset: '1440', reminder_custom_amount: '', reminder_custom_unit: '' },
      { reminder_offset: '1440', ...none }],
  ];
  for (const [fields, expected] of cases) {
    const r = await call('POST', '/', { name: 'Richtig', birth_date: '1990-01-01', ...fields });
    assert.equal(r.status, 201, `${JSON.stringify(fields)}: ${r.body?.error}`);
    assert.deepEqual(reminderRow(r.body.data.id), expected, JSON.stringify(fields));
  }
});

test('PUT /:id: ungueltige neue Erinnerung → 400, nichts geschrieben', async () => {
  const created = await call('POST', '/', { name: 'Putprobe', birth_date: '1990-01-01', reminder_offset: '1440' });
  const id = created.body.data.id;
  for (const fields of [
    { reminder_offset: '-5' },
    { reminder_offset: 'bald' },
    { reminder_custom_amount: 0 },
    { reminder_custom_unit: 'years' },
  ]) {
    const r = await call('PUT', `/${id}`, { name: 'Umbenannt', ...fields });
    assert.equal(r.status, 400, JSON.stringify(fields));
  }
  const row = db.prepare('SELECT name, reminder_offset FROM birthdays WHERE id = ?').get(id);
  assert.deepEqual({ ...row }, { name: 'Putprobe', reminder_offset: '1440' });
});

test('PUT /:id: gespeicherte Altwerte sperren kein PUT (Bestandsschutz)', async () => {
  // Werte, die heute nicht mehr angenommen wuerden - direkt geschrieben, wie
  // sie ueber die alte API in eine Installation gekommen sein koennen.
  const id = db.prepare(`
    INSERT INTO birthdays (name, birth_date, created_by, reminder_offset, reminder_custom_amount, reminder_custom_unit)
    VALUES ('Altbestand', '1980-05-05', ?, '-60', 5000, 'months')
  `).run(USER).lastInsertRowid;
  const legacy = { reminder_offset: '-60', reminder_custom_amount: 5000, reminder_custom_unit: 'months' };

  // 1. Der Editor schickt die Erinnerung nicht mit, wenn niemand sie aendert.
  const renamed = await call('PUT', `/${id}`, { name: 'Altbestand neu', notes: 'x' });
  assert.equal(renamed.status, 200, renamed.body?.error);
  assert.deepEqual(reminderRow(id), legacy, 'ungeschickte Felder bleiben stehen');

  // 2. Eine API-Rundreise (GET, ein Feld aendern, PUT) schickt sie zurueck.
  const roundTrip = await call('PUT', `/${id}`, { name: 'Rundreise', ...legacy });
  assert.equal(roundTrip.status, 200, roundTrip.body?.error);
  assert.deepEqual(reminderRow(id), legacy);
  // ... auch in der Schreibweise des Editors: Zahlenfeld als Text.
  const asText = await call('PUT', `/${id}`, { ...legacy, reminder_custom_amount: '5000' });
  assert.equal(asText.status, 200, asText.body?.error);
  assert.deepEqual(reminderRow(id), legacy);

  // 3. Waehlt jemand im Editor eine Vorgabe, gehen alle drei Felder mit - auch
  //    die verborgene Anzahl, die seit dem Oeffnen den gespeicherten Wert zeigt.
  const changed = await call('PUT', `/${id}`, {
    reminder_offset: '1440', reminder_custom_amount: '5000', reminder_custom_unit: 'minutes',
  });
  assert.equal(changed.status, 200, changed.body?.error);
  assert.deepEqual(reminderRow(id), { reminder_offset: '1440', reminder_custom_amount: 5000, reminder_custom_unit: 'minutes' });

  // 4. Der Altwert gilt nur, solange er in SEINER Zeile steht: neu ist er ungueltig.
  const other = await call('PUT', `/${id}`, { reminder_offset: '-60' });
  assert.equal(other.status, 400);
});

// --------------------------------------------------------------------------
// GET / (Seiteneffekt, Filter, Sortierung + Tiebreak)
// --------------------------------------------------------------------------
test('GET /: syncAllBirthdayReminders materialisiert Kalender-Event für roh eingefügten Datensatz', async () => {
  const id = db.prepare(`INSERT INTO birthdays (name, birth_date, created_by) VALUES ('Roh','1970-11-11',?)`).run(USER).lastInsertRowid;
  assert.equal(db.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(id).calendar_event_id, null);
  const r = await call('GET', '/');
  assert.equal(r.status, 200);
  // GET hat den Sync ausgelöst → Event ist jetzt verknüpft.
  assert.ok(db.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(id).calendar_event_id);
});

test('GET /: eine im Kalender gewaehlte Farbe uebersteht den Abgleich, bei jedem Geburtstag', async () => {
  // Gemeldet per Mail: zwei Geburtstage im Kalender auf dieselbe Farbe gestellt,
  // und der erste verlor sie wieder. Der Abgleich schrieb BIRTHDAY_COLOR bei
  // jedem Lauf zurueck, also hielt nur der zuletzt gespeicherte Termin seine Wahl.
  const a = await call('POST', '/', { name: 'Farbe A', birth_date: '1980-03-03' });
  const b = await call('POST', '/', { name: 'Farbe B', birth_date: '1981-04-04' });
  const eventOf = (id) => db.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(id).calendar_event_id;
  const colorOf = (id) => db.prepare('SELECT color FROM calendar_events WHERE id = ?').get(eventOf(id)).color;
  assert.equal(colorOf(a.body.data.id), BIRTHDAY_COLOR, 'ein neuer Termin bekommt die Geburtstagsfarbe');

  db.prepare('UPDATE calendar_events SET color = ? WHERE id = ?').run('#2563EB', eventOf(a.body.data.id));
  await call('GET', '/');
  db.prepare('UPDATE calendar_events SET color = ? WHERE id = ?').run('#2563EB', eventOf(b.body.data.id));
  await call('GET', '/');

  assert.equal(colorOf(a.body.data.id), '#2563EB');
  assert.equal(colorOf(b.body.data.id), '#2563EB');

  // Bearbeiten des Geburtstags selbst nimmt die Wahl ebenfalls nicht weg.
  await call('PUT', `/${a.body.data.id}`, { notes: 'neu' });
  assert.equal(colorOf(a.body.data.id), '#2563EB');
});

test('GET /: ein Abgleich ohne Aenderung schreibt keinen Kalendertermin', async () => {
  // Der Abgleich haengt an jedem GET /birthdays, an jeder Erinnerungsabfrage und
  // am Benachrichtigungslauf, der alle 60 Sekunden fuer jedes aktive Konto
  // laeuft. Er schrieb jeden Geburtstagstermin bei jedem Lauf neu, auch wenn
  // sich nichts geaendert hatte: jede Zeile bekam einen neuen `updated_at`
  // (Trigger), und der Suchindex wurde je Zeile geloescht und neu eingetragen.
  // Gezaehlt wird am Trigger, nicht an `updated_at`: die Spalte hat
  // Sekundenaufloesung, zwei Laeufe in derselben Sekunde saehen gleich aus.
  db.exec('CREATE TEMP TABLE IF NOT EXISTS event_update_log (id INTEGER)');
  db.exec('CREATE TEMP TRIGGER IF NOT EXISTS trg_event_update_log AFTER UPDATE ON calendar_events BEGIN INSERT INTO event_update_log VALUES (NEW.id); END');
  const updates = () => db.prepare('SELECT COUNT(*) AS n FROM event_update_log').get().n;
  const reset = () => db.exec('DELETE FROM event_update_log');
  try {
    const created = await call('POST', '/', { name: 'Ruhe', birth_date: '1975-05-05', name_day: '06-06' });
    assert.equal(created.status, 201);
    const row = () => db.prepare('SELECT * FROM birthdays WHERE id = ?').get(created.body.data.id);
    await call('GET', '/'); // einmal einschwingen
    const events = db.prepare('SELECT COUNT(*) AS n FROM birthdays WHERE created_by = ? AND calendar_event_id IS NOT NULL').get(USER).n;
    assert.ok(events >= 2, 'der Lauf hat mehrere Geburtstagstermine vor sich');

    reset();
    await call('GET', '/');
    await call('GET', '/upcoming');
    assert.equal(updates(), 0, 'zwei Abrufe ohne Aenderung schreiben keine Zeile in calendar_events');

    // Eine echte Aenderung kommt weiter an: der Name steht im Titel des Termins.
    reset();
    db.prepare('UPDATE birthdays SET name = ? WHERE id = ?').run('Unruhe', created.body.data.id);
    await call('GET', '/');
    const title = db.prepare('SELECT title FROM calendar_events WHERE id = ?').get(row().calendar_event_id).title;
    assert.match(title, /Unruhe/);
    assert.ok(updates() >= 1, 'der geaenderte Termin wurde geschrieben');

    // Der gespiegelte Zweig: ein Termin, den ein Provider traegt, wird ohne
    // Aenderung ebenso wenig angefasst und nicht zum Senden vorgemerkt.
    const eventId = row().calendar_event_id;
    db.prepare("UPDATE calendar_events SET external_source = 'google', external_calendar_id = 'cal-1', end_datetime = start_datetime, outbound_dirty = 0 WHERE id = ?").run(eventId);
    reset();
    await call('GET', '/');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM event_update_log WHERE id = ?').get(eventId).n, 0, 'gespiegelter Termin ohne Aenderung bleibt unberuehrt');
    assert.equal(db.prepare('SELECT outbound_dirty FROM calendar_events WHERE id = ?').get(eventId).outbound_dirty, 0);

    db.prepare('UPDATE birthdays SET name = ? WHERE id = ?').run('Gespiegelt', created.body.data.id);
    await call('GET', '/');
    const mirrored = db.prepare('SELECT title, outbound_dirty FROM calendar_events WHERE id = ?').get(eventId);
    assert.match(mirrored.title, /Gespiegelt/);
    assert.equal(mirrored.outbound_dirty, 1, 'eine echte Aenderung wird weiter zum Senden vorgemerkt');
  } finally {
    db.exec('DROP TRIGGER IF EXISTS trg_event_update_log');
    db.exec('DROP TABLE IF EXISTS event_update_log');
  }
});

test('GET /?q=: filtert nach Name (LIKE)', async () => {
  const r = await call('GET', '/?q=Lena');
  assert.equal(r.status, 200);
  assert.ok(r.body.data.length >= 1);
  assert.ok(r.body.data.every((b) => b.name.includes('Lena')));
});

test('GET /: aufsteigend nach days_until, Gleichstand → Name (Tiebreak)', async () => {
  // Zwei Geburtstage mit identischer MM-DD → gleiches days_until → Tiebreak über Name.
  await call('POST', '/', { name: 'Zeta', birth_date: '1991-09-09' });
  await call('POST', '/', { name: 'Alpha', birth_date: '1992-09-09' });
  const r = await call('GET', '/');
  const names = r.body.data.map((b) => b.name);
  const ia = names.indexOf('Alpha');
  const iz = names.indexOf('Zeta');
  assert.ok(ia >= 0 && iz >= 0);
  assert.ok(ia < iz, 'Alpha vor Zeta bei gleichem days_until');
  // Global aufsteigend nach days_until.
  const du = r.body.data.map((b) => b.days_until);
  for (let i = 1; i < du.length; i++) assert.ok(du[i] >= du[i - 1], 'days_until aufsteigend');
});

// --------------------------------------------------------------------------
// GET /upcoming (limit-Clamp + Slice)
// --------------------------------------------------------------------------
test('GET /upcoming: limit=2 = erste zwei von GET / (gleiche Sortierung)', async () => {
  const all = await call('GET', '/');
  const up = await call('GET', '/upcoming?limit=2');
  assert.equal(up.status, 200);
  assert.equal(up.body.data.length, 2);
  assert.deepEqual(up.body.data.map((b) => b.id), all.body.data.slice(0, 2).map((b) => b.id));
});

test('GET /upcoming: a closer name day does not change birthday ordering', async () => {
  const monthDayAfter = (days) => {
    const date = new Date();
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() + days);
    return `${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };
  const closerBirthday = await call('POST', '/', {
    name: 'Closer birthday',
    birth_date: `2000-${monthDayAfter(5)}`,
  });
  const closerNameDay = await call('POST', '/', {
    name: 'Closer name day',
    birth_date: `2000-${monthDayAfter(40)}`,
    name_day: monthDayAfter(1),
  });

  const upcoming = await call('GET', '/upcoming?limit=50');
  const ids = upcoming.body.data.map((birthday) => birthday.id);
  assert.ok(ids.indexOf(closerBirthday.body.data.id) < ids.indexOf(closerNameDay.body.data.id));
});

test('GET /upcoming: ungültiges limit → Default 5', async () => {
  const up = await call('GET', '/upcoming?limit=abc');
  assert.equal(up.status, 200);
  assert.ok(up.body.data.length <= 5);
});

// --------------------------------------------------------------------------
// Identitätsfarbe des verknüpften Mitglieds
// --------------------------------------------------------------------------
/**
 * REGEL: eine Person zeigt sich überall in ihrer Identitätsfarbe (DESIGN.md,
 * Colors: die Identitätsfarben-Regel).
 *
 * `SELECT * FROM birthdays` lieferte `family_user_id`, aber nicht die Farbe
 * dahinter - und damit saß jedes Haushaltsmitglied in der Geburtstagsliste auf
 * derselben neutralen Scheibe wie eine Tante ohne Zugang, während dieselbe
 * Person auf der Übersichtskachel ihre eigene trug. Der Join gehört zu ALLEN
 * drei Lesewegen (Liste, /upcoming, Einzelabruf nach Schreiben), sonst kommt
 * die Lücke an einem davon zurück.
 */
test('GET /, /upcoming und PUT liefern Farbe und Namen des verknüpften Mitglieds', async () => {
  const member = db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, avatar_color)
     VALUES ('emma','Emma Johnson','x','member','#DB2777')`,
  ).run().lastInsertRowid;
  const created = await call('POST', '/', { name: 'Emma', birth_date: '2015-03-04' });
  db.prepare('UPDATE birthdays SET family_user_id = ? WHERE id = ?').run(member, created.body.data.id);

  const inList = (res) => res.body.data.find((b) => b.id === created.body.data.id);

  const list = await call('GET', '/');
  assert.equal(inList(list).family_avatar_color, '#DB2777');
  assert.equal(inList(list).family_display_name, 'Emma Johnson');

  const upcoming = await call('GET', '/upcoming?limit=50');
  assert.equal(inList(upcoming).family_avatar_color, '#DB2777');

  const updated = await call('PUT', `/${created.body.data.id}`, { notes: 'mag Kuchen' });
  assert.equal(updated.body.data.family_avatar_color, '#DB2777');

  // Und die Gegenrichtung: wer zu niemandem gehört, bekommt keine Farbe
  // angedichtet - er ist neutral, nicht modul-getönt.
  const loose = await call('POST', '/', { name: 'Tante Claire', birth_date: '1989-08-30' });
  const after = await call('GET', '/');
  assert.equal(after.body.data.find((b) => b.id === loose.body.data.id).family_avatar_color, null);
});

// --------------------------------------------------------------------------
// PUT /:id (404, Validierung, partielles COALESCE-Update)
// --------------------------------------------------------------------------
test('PUT /:id: nicht existent → 404', async () => {
  const r = await call('PUT', '/999999', { name: 'egal' });
  assert.equal(r.status, 404);
});

test('PUT /:id: ungültiges Geburtsdatum → 400', async () => {
  const base = await call('POST', '/', { name: 'PutBase', birth_date: '1990-06-06' });
  const r = await call('PUT', `/${base.body.data.id}`, { birth_date: 'kaputt' });
  assert.equal(r.status, 400);
});

test('PUT /:id: partielles Update - nur notes ändert sich, Name/Datum bleiben (COALESCE)', async () => {
  const base = await call('POST', '/', { name: 'Orig', birth_date: '1990-05-15', notes: 'n1' });
  const id = base.body.data.id;
  const r = await call('PUT', `/${id}`, { notes: 'n2' });
  assert.equal(r.status, 200);
  const row = db.prepare('SELECT name, birth_date, notes FROM birthdays WHERE id = ?').get(id);
  assert.equal(row.name, 'Orig');        // unverändert
  assert.equal(row.birth_date, '1990-05-15'); // unverändert
  assert.equal(row.notes, 'n2');         // aktualisiert
});

test('PUT /:id: notes leer → NULL; Name aktualisierbar', async () => {
  const base = await call('POST', '/', { name: 'Vorher', birth_date: '1988-08-08', notes: 'weg' });
  const id = base.body.data.id;
  const r = await call('PUT', `/${id}`, { name: 'Nachher', notes: '' });
  assert.equal(r.status, 200);
  const row = db.prepare('SELECT name, notes FROM birthdays WHERE id = ?').get(id);
  assert.equal(row.name, 'Nachher');
  assert.equal(row.notes, null);
});

test('PUT /:id: preserves a name day on partial update and can clear it', async () => {
  const base = await call('POST', '/', {
    name: 'NamenstagPut',
    birth_date: '1988-08-08',
    name_day: '03-19',
  });
  const id = base.body.data.id;

  const partial = await call('PUT', `/${id}`, { notes: 'unverändert am Namenstag' });
  assert.equal(partial.status, 200);
  assert.equal(partial.body.data.name_day, '03-19');

  const cleared = await call('PUT', `/${id}`, { name_day: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.data.name_day, null);
  assert.equal(cleared.body.data.next_name_day, null);
  assert.equal(cleared.body.data.name_day_days_until, null);
});

test('PUT /:id: ungültiges Foto → 400 (Bestand unverändert)', async () => {
  const base = await call('POST', '/', { name: 'FotoPut', birth_date: '1994-02-02', photo_data: VALID_PHOTO });
  const id = base.body.data.id;
  const r = await call('PUT', `/${id}`, { photo_data: 'kein-data-url' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /valid image data URL/);
  assert.equal(db.prepare('SELECT photo_data FROM birthdays WHERE id = ?').get(id).photo_data, VALID_PHOTO);
});

test('PUT /:id: gültiges Foto ersetzt Bestand; leeres Foto → NULL', async () => {
  const base = await call('POST', '/', { name: 'FotoSwap', birth_date: '1995-03-03' });
  const id = base.body.data.id;
  // Ein echter WebP-Kopf: 'RIFF' + Groesse + 'WEBP'. Vorher stand hier nur
  // 'UklGRg==' ('RIFF'), was ein gueltiger String, aber nie ein gueltiges Bild
  // war - seit #937 prueft der Upload den Inhalt und nicht nur die Deklaration.
  const newPhoto = 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA==';
  const put = await call('PUT', `/${id}`, { photo_data: newPhoto });
  assert.equal(put.status, 200);
  assert.equal(db.prepare('SELECT photo_data FROM birthdays WHERE id = ?').get(id).photo_data, newPhoto);
  const cleared = await call('PUT', `/${id}`, { photo_data: '' });
  assert.equal(cleared.status, 200);
  assert.equal(db.prepare('SELECT photo_data FROM birthdays WHERE id = ?').get(id).photo_data, null);
});

// --------------------------------------------------------------------------
// DELETE /:id (404, Artefakt-Aufräumen)
// --------------------------------------------------------------------------
test('DELETE /:id: nicht existent → 404', async () => {
  const r = await call('DELETE', '/999999');
  assert.equal(r.status, 404);
});

test('DELETE /:id: removes birthday and name day with both calendar events and reminders', async () => {
  const created = await call('POST', '/', {
    name: 'ToDelete',
    birth_date: '1993-04-04',
    name_day: '04-05',
  });
  const id = created.body.data.id;
  const links = db.prepare(`
    SELECT calendar_event_id, name_day_calendar_event_id FROM birthdays WHERE id = ?
  `).get(id);
  assert.ok(links.calendar_event_id);
  assert.ok(links.name_day_calendar_event_id);
  const r = await call('DELETE', `/${id}`);
  assert.equal(r.status, 204);
  assert.equal(db.prepare('SELECT id FROM birthdays WHERE id = ?').get(id), undefined);
  for (const eventId of [links.calendar_event_id, links.name_day_calendar_event_id]) {
    assert.equal(db.prepare('SELECT id FROM calendar_events WHERE id = ?').get(eventId), undefined);
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM reminders WHERE entity_id = ?`).get(eventId).n, 0);
  }
});

// --------------------------------------------------------------------------
// GET /meta/options
// --------------------------------------------------------------------------
test('GET /meta/options: liefert Foto-Limit + akzeptierte Bildtypen', async () => {
  const r = await call('GET', '/meta/options');
  assert.equal(r.status, 200);
  assert.equal(r.body.data.photoMaxBytes, 6_990_507);
  assert.deepEqual(r.body.data.acceptedImageTypes, ['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
});

// --------------------------------------------------------------------------
// Stichtag und Zone: die des Haushalts, nicht die der Maschine
// --------------------------------------------------------------------------
/* Diese Probe verschiebt die Haushaltszone BEWUSST - sonst bliebe die Suite
 * gegen genau die Fehlerklasse blind, die sie sehen müsste.
 *
 * Zwei Stellen lesen den Haushalt (#829): `syncBirthdayReminder` für den
 * Erinnerungszeitpunkt, `hydrateBirthday` für das, was die Leserouten
 * ausliefern. Beide je zweimal, über `todayKey(database, from)` und
 * `householdTimeZone(database)`.
 *
 * Gemessen am 2026-09-09 gegen main, und zwar je Sonde EINZELN - die beiden
 * Fassungen sind unterschiedlich gut gedeckt:
 *
 *   `todayKey(null, from)` (zweiargumentig)   sechzehn Suiten grün, alle blind
 *   `householdTimeZone(null)` (einargumentig) test:household-timezone fällt,
 *                                             test:birthday-localization fällt
 *                                             unter TZ=UTC (der CI-Zone)
 *
 * Der Unterschied ist kein Zufall: der Guard in test/test-household-timezone.js
 * fängt die einargumentige Form und lässt die zweiargumentige durch.
 *
 * Die Form, gegen die keine der beiden Fassungen ankommt: EIN fester Zeitpunkt,
 * zweimal gelesen, beiderseits der Datumsgrenze. 2026-01-01T11:00Z ist in
 * Honolulu (-10) noch der 1. Januar, in Kiritimati (+14) schon der 2. - und der
 * Geburtstag liegt auf dem 1. Januar:
 *
 *   Honolulu    Stichtag 2026-01-01 → nächster 2026-01-01 → Mittag = 22:00Z
 *   Kiritimati  Stichtag 2026-01-02 → nächster 2027-01-01 → Mittag = 22:00Z
 *
 * Ein Jahr Abstand aus demselben Zeitpunkt. Die Erwartungen sind Literale, und
 * keine Serverzone erfüllt beide zugleich: die erste verlangt Offset -10, die
 * zweite +14, und im Lauf ist die Serverzone konstant. Über alle 418 Zonen aus
 * `Intl.supportedValuesOf('timeZone')` durchgerechnet überlebt keine.
 */
test('Stichtag und Erinnerung folgen der Haushaltszone, nicht der des Servers', () => {
  // reminder_offset explizit auf "keine Vorlaufzeit": ohne den Wert stünde in
  // der Spalte NULL, und die Literale unten hingen still an dem 0, das
  // `getOffsetMinutes` daraus macht. Bekäme die Spalte je einen Default,
  // verschöben sich beide Erwartungen - und die Meldung zeigte auf die Zone.
  const rowId = db.prepare(`
    INSERT INTO birthdays (name, birth_date, reminder_offset, created_by) VALUES (?, ?, '0', ?)
  `).run('Zonenprobe', '1990-01-01', USER).lastInsertRowid;
  const FROM = new Date('2026-01-01T11:00:00Z');

  const withHouseholdIn = (zone) => {
    db.prepare('INSERT OR REPLACE INTO sync_config (key, value) VALUES (?, ?)')
      .run('household_timezone', zone);
    const row = db.prepare('SELECT * FROM birthdays WHERE id = ?').get(rowId);
    const synced = syncBirthdayArtifacts(db, row, FROM);
    assert.ok(synced.calendar_event_id, `kein Kalender-Event angelegt (${zone})`);
    const reminder = db.prepare(`
      SELECT remind_at FROM reminders
      WHERE entity_type = 'event' AND entity_id = ? AND created_by = ? AND dismissed = 0
      ORDER BY id DESC LIMIT 1
    `).get(synced.calendar_event_id, USER);
    return {
      stichtag:  todayKey(db, FROM),
      remind_at: reminder?.remind_at,
      hydriert:  hydrateBirthday(db, row, FROM),
    };
  };

  try {
    const honolulu   = withHouseholdIn('Pacific/Honolulu');
    const kiritimati = withHouseholdIn('Pacific/Kiritimati');

    // Die Prämisse zuerst, sonst sagt ein Fehlschlag unten das Falsche: liegen
    // die beiden Zonen bei FROM nicht auf verschiedenen Kalendertagen, prüft
    // der Rest nichts mehr. Kiritimati ist die einzige Zone der Erde auf +14;
    // eine tzdata-Änderung dort meldet sich hier, nicht als Zonenfehler.
    assert.equal(honolulu.stichtag,   '2026-01-01', 'Honolulu (-10) muss bei FROM noch der 1. Januar sein');
    assert.equal(kiritimati.stichtag, '2026-01-02', 'Kiritimati (+14) muss bei FROM schon der 2. Januar sein');

    // syncBirthdayReminder
    assert.equal(honolulu.remind_at, '2026-01-01T22:00:00.000Z',
      'in Honolulu ist der Geburtstag heute - erinnert wird mittags, dort');
    assert.equal(kiritimati.remind_at, '2026-12-31T22:00:00.000Z',
      'in Kiritimati ist der Geburtstag vorbei - erinnert wird nächstes Jahr, mittags dort');

    // hydrateBirthday - dieselbe Frage an der Stelle, die GET / und /upcoming
    // ausliefern. Ohne diese zwei Zeilen bliebe die Route-Schicht der Suite
    // gegen dieselbe Verwechslung blind.
    assert.equal(honolulu.hydriert.next_birthday,   '2026-01-01');
    assert.equal(honolulu.hydriert.days_until,      0);
    assert.equal(kiritimati.hydriert.next_birthday, '2027-01-01');
    assert.equal(kiritimati.hydriert.days_until,    364);
  } finally {
    // Zurück in den Ausgangszustand dieser Suite: KEIN Eintrag. Der Test steht
    // heute zuletzt in der Datei, aber darauf verlässt sich das Aufräumen
    // nicht - wer hier einen Test anfügt, soll dieselbe Zone vorfinden wie die
    // Tests darüber.
    db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
    deleteBirthdayArtifacts(db, db.prepare('SELECT * FROM birthdays WHERE id = ?').get(rowId));
    db.prepare('DELETE FROM birthdays WHERE id = ?').run(rowId);
  }
});

// Eine verworfene Geburtstagserinnerung kam zurueck: `syncBirthdayReminder`
// suchte nur UNverworfene Zeilen, fand nach dem Verwerfen keine, loeschte alles
// und legte dieselbe Erinnerung unverworfen neu an. `GET /reminders/pending`
// gleicht bei jedem Poll ab, also stand sie nach einer Minute wieder da, und der
// Push-Scheduler sah ein leeres `pushed_at`. Gefunden am 13.09.2026 beim
// Handlauf-Fix zu #1160. Verglichen wird relativ zur ersten Zeile, damit die
// Maschinenzone der Suite hier keine Rolle spielt.
test('eine verworfene Geburtstagserinnerung bleibt verworfen, bis sich ihr Termin aendert', () => {
  const rowId = db.prepare(`
    INSERT INTO birthdays (name, birth_date, reminder_offset, created_by) VALUES (?, ?, '1440', ?)
  `).run('Verwerfprobe', '1990-03-10', USER).lastInsertRowid;
  const ON_BIRTHDAY = new Date('2026-03-10T12:00:00Z');
  const sync = () => syncBirthdayArtifacts(db, db.prepare('SELECT * FROM birthdays WHERE id = ?').get(rowId), ON_BIRTHDAY);
  const rows = (eventId) => db.prepare(`
    SELECT id, remind_at, dismissed, pushed_at FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? AND created_by = ? ORDER BY id
  `).all(eventId, USER);

  try {
    const { calendar_event_id: eventId } = sync();
    assert.ok(eventId, 'Fixture: der Geburtstag hat einen Kalendertermin');
    const [first, ...rest] = rows(eventId);
    assert.equal(rest.length, 0, 'Fixture: genau eine Erinnerung');

    const PUSHED = '2026-03-09T12:00:00.000Z';
    db.prepare('UPDATE reminders SET dismissed = 1, pushed_at = ? WHERE id = ?').run(PUSHED, first.id);
    sync();
    assert.deepEqual(rows(eventId), [{ ...first, dismissed: 1, pushed_at: PUSHED }],
      'derselbe Termin: die verworfene Zeile bleibt, und keine unverworfene kommt daneben');

    // Aendert sich der Termin der Erinnerung, ist es eine neue Erinnerung.
    db.prepare("UPDATE birthdays SET reminder_offset = '2880' WHERE id = ?").run(rowId);
    sync();
    const [moved, ...others] = rows(eventId);
    assert.equal(others.length, 0, 'der alte Termin wird ersetzt, nicht ergaenzt');
    assert.notEqual(moved.remind_at, first.remind_at);
    assert.equal(moved.dismissed, 0, 'ein anderer Vorlauf erinnert neu');
  } finally {
    deleteBirthdayArtifacts(db, db.prepare('SELECT * FROM birthdays WHERE id = ?').get(rowId));
    db.prepare('DELETE FROM birthdays WHERE id = ?').run(rowId);
  }
});

// --------------------------------------------------------------------------
// Geburtstag ohne Jahr (#2095): iCloud speicherte "Jahr unbekannt" als 1604,
// Yuvomi zeigte es als echtes Jahr und "wird 422". Die Marke `year_unknown`
// haelt Tag und Monat, das Datum traegt das Platzhalterjahr 2000.
// --------------------------------------------------------------------------
test('ohne Jahr: kein Alter aus dem Platzhalterjahr (#2095)', () => {
  assert.equal(nextBirthdayAge('2000-03-15', '2026-10-20', true), null);
  assert.equal(nextBirthdayAge('2000-03-15', '2026-10-20'), 27, 'mit Jahr bleibt das Alter');
  const row = { id: 1, name: 'X', birth_date: '2000-03-15', year_unknown: 1, name_day: null };
  const hydrated = hydrateBirthday(db, row, new Date('2026-10-20T12:00:00Z'));
  assert.equal(hydrated.next_age, null);
  assert.equal(hydrated.next_birthday, '2027-03-15', 'der naechste Geburtstag zaehlt weiter');
});

test('POST /: year_unknown speichert Tag und Monat mit Platzhalterjahr, ohne Alter (#2095)', async () => {
  // 1987 hat keinen 29.02. - ohne Jahr zaehlt nur Tag und Monat.
  const r = await call('POST', '/', { name: 'Ohne Jahr', birth_date: '1987-02-29', year_unknown: true });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const bd = r.body.data;
  assert.equal(bd.birth_date, '2000-02-29');
  assert.equal(bd.year_unknown, 1);
  assert.equal(bd.next_age, null);
  assert.ok(['02-28', '02-29'].includes(bd.next_birthday.slice(5)), bd.next_birthday);
  assert.equal(bd.days_until, daysUntilBirthday('2000-02-29'));

  const ev = db.prepare(`
    SELECT e.start_datetime, e.description FROM calendar_events e
    JOIN birthdays b ON b.calendar_event_id = e.id WHERE b.id = ?
  `).get(bd.id);
  assert.equal(ev.start_datetime, '2000-02-29', 'die Serie beginnt nicht im Jahr 1604');
  assert.doesNotMatch(ev.description, /2000|29/, 'die Beschreibung nennt kein Platzhalterdatum');
});

test('POST /: year_unknown nimmt 0/1 und lehnt anderes ab (#2095)', async () => {
  const one = await call('POST', '/', { name: 'Eins', birth_date: '1990-04-01', year_unknown: 1 });
  assert.equal(one.status, 201);
  assert.equal(one.body.data.birth_date, '2000-04-01');
  const zero = await call('POST', '/', { name: 'Null', birth_date: '1990-04-01', year_unknown: 0 });
  assert.equal(zero.status, 201);
  assert.equal(zero.body.data.birth_date, '1990-04-01');
  assert.equal(zero.body.data.year_unknown, 0);
  const bad = await call('POST', '/', { name: 'Falsch', birth_date: '1990-04-01', year_unknown: 'yes' });
  assert.equal(bad.status, 400);
  assertNamesField(bad, 'year_unknown', /year_unknown/);
});

test('PUT /:id: Jahr unbekannt setzen und mit echtem Jahr wieder abnehmen (#2095)', async () => {
  const created = await call('POST', '/', { name: 'Wechsel', birth_date: '1975-11-03' });
  const id = created.body.data.id;

  const yearless = await call('PUT', `/${id}`, { year_unknown: true });
  assert.equal(yearless.status, 200);
  assert.equal(yearless.body.data.birth_date, '2000-11-03', 'das alte Jahr weicht dem Platzhalter');
  assert.equal(yearless.body.data.next_age, null);

  // Ein Namenswechsel ohne die Marke laesst sie stehen.
  const renamed = await call('PUT', `/${id}`, { name: 'Wechsel neu', birth_date: '2000-11-03' });
  assert.equal(renamed.body.data.year_unknown, 1);

  // Abnehmen ohne Jahr hiesse: 2000 waere still das Geburtsjahr.
  const noYear = await call('PUT', `/${id}`, { year_unknown: false });
  assert.equal(noYear.status, 400);
  assert.equal(db.prepare('SELECT year_unknown FROM birthdays WHERE id = ?').get(id).year_unknown, 1);

  const withYear = await call('PUT', `/${id}`, { year_unknown: false, birth_date: '1975-11-03' });
  assert.equal(withYear.status, 200);
  assert.equal(withYear.body.data.birth_date, '1975-11-03');
  assert.equal(withYear.body.data.year_unknown, 0);
  assert.equal(withYear.body.data.next_age, nextBirthdayAge('1975-11-03'));
});

test('OpenAPI beschreibt year_unknown an Geburtstag und Kontakt (#2095)', async () => {
  const { schemas } = await import('../server/openapi/schemas.js');
  for (const name of ['BirthdayCreateInput', 'BirthdayUpdateInput']) {
    const prop = schemas[name].properties.year_unknown;
    assert.ok(prop, `${name} nennt year_unknown`);
    // null zaehlt in der Route als false und steht seit #2810 im Schema.
    assert.deepEqual(prop.oneOf.map((o) => o.type), ['boolean', 'integer', 'null'], 'true/false, 0/1 und null wie die Route');
  }
  const { contactsPaths } = await import('../server/openapi/paths/contacts.js');
  const paths = contactsPaths();
  assert.match(paths['/api/v1/contacts'].post.description, /birthday_year_unknown/);
  assert.match(paths['/api/v1/contacts/{id}'].put.description, /birthday_year_unknown/);
});

// --------------------------------------------------------------------------
// birthday_people: who a birthday matters to (#2233)
// --------------------------------------------------------------------------
test('birthday_people: table has ON DELETE CASCADE FKs and indexes user_id (#2233)', () => {
  const fks = db.prepare('PRAGMA foreign_key_list(birthday_people)').all();
  assert.equal(fks.length, 2, 'two foreign keys: birthday_id and user_id');
  const byFrom = new Map(fks.map((/** @type {any} */ fk) => [fk.from, fk]));
  assert.equal(byFrom.get('birthday_id')?.table, 'birthdays');
  assert.equal(byFrom.get('birthday_id')?.on_delete, 'CASCADE');
  assert.equal(byFrom.get('user_id')?.table, 'users');
  assert.equal(byFrom.get('user_id')?.on_delete, 'CASCADE');
  const indexes = db.prepare('PRAGMA index_list(birthday_people)').all();
  assert.ok(indexes.some((/** @type {any} */ idx) => idx.name === 'idx_birthday_people_user'), 'index on user_id');
});

test('POST/PUT/GET birthdays: person_ids syncs people and calendar event_assignments without fanning out reminders (#2233)', async () => {
  const alice = Number(db.prepare(`INSERT INTO users (username, display_name, password_hash, role, avatar_color) VALUES ('bp_alice','Alice','x','member','#112233')`).run().lastInsertRowid);
  const bob = Number(db.prepare(`INSERT INTO users (username, display_name, password_hash, role, avatar_color) VALUES ('bp_bob','Bob','x','member','#445566')`).run().lastInsertRowid);
  const worker = Number(db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('bp_worker','Worker','x','member')`).run().lastInsertRowid);
  db.prepare(`INSERT INTO housekeeping_workers (user_id) VALUES (?)`).run(worker);
  /** @param {number} a @param {number} b */
  const asc = (a, b) => a - b;

  // Create with no person_ids: empty arrays, no event_assignments.
  const nobody = await call('POST', '/', { name: 'All Household', birth_date: '1980-05-10' });
  assert.equal(nobody.status, 201);
  assert.deepEqual(nobody.body.data.person_ids, []);
  assert.deepEqual(nobody.body.data.people, []);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM event_assignments WHERE event_id = ?').get(nobody.body.data.calendar_event_id).n,
    0,
    'unassigned birthday has no event_assignments',
  );

  // Create with person_ids (and name_day to verify both synced calendar events).
  const created = await call('POST', '/', {
    name: 'Tante Bea',
    birth_date: '1965-06-15',
    name_day: '09-20',
    person_ids: [alice, bob],
  });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  assert.deepEqual(created.body.data.person_ids.slice().sort(asc), [alice, bob].sort(asc));
  assert.deepEqual(
    created.body.data.people.map((/** @type {any} */ p) => p.display_name).sort(),
    ['Alice', 'Bob'],
  );

  const eventId = created.body.data.calendar_event_id;
  const nameDayEventId = created.body.data.name_day_calendar_event_id;
  assert.ok(eventId && nameDayEventId, 'both calendar events exist');
  const assignedOnEvent = db.prepare('SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id').pluck().all(eventId);
  const assignedOnNameDay = db.prepare('SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id').pluck().all(nameDayEventId);
  assert.deepEqual(assignedOnEvent, [alice, bob].sort(asc));
  assert.deepEqual(assignedOnNameDay, [alice, bob].sort(asc));

  // Reminder ownership stays strictly with the creator (USER), not fanned out to Alice or Bob.
  const reminderOwners = db.prepare("SELECT DISTINCT created_by FROM reminders WHERE entity_type = 'event' AND entity_id = ?").pluck().all(eventId);
  assert.deepEqual(reminderOwners, [Number(USER)], 'reminders belong only to creator');

  // GET / and GET /upcoming include people and person_ids.
  const list = await call('GET', '/');
  assert.equal(list.status, 200);
  const listed = list.body.data.find((/** @type {any} */ b) => b.id === id);
  assert.ok(listed);
  assert.deepEqual(listed.person_ids.slice().sort(asc), [alice, bob].sort(asc));
  assert.equal(listed.people.length, 2);

  const upcoming = await call('GET', '/upcoming?limit=50');
  assert.equal(upcoming.status, 200);
  const listedUpcoming = upcoming.body.data.find((/** @type {any} */ b) => b.id === id);
  assert.ok(listedUpcoming);
  assert.deepEqual(listedUpcoming.person_ids.slice().sort(asc), [alice, bob].sort(asc));

  // Reject non-member and unknown user id on create/update.
  const badMember = await call('POST', '/', { name: 'Bad Worker', birth_date: '1990-01-01', person_ids: [worker] });
  assert.equal(badMember.status, 400);
  const badUnknown = await call('POST', '/', { name: 'Bad Unknown', birth_date: '1990-01-01', person_ids: [999999] });
  assert.equal(badUnknown.status, 400);

  // Already-stored non-member stays valid when editing other fields (DECISIONS #4).
  db.prepare('INSERT INTO birthday_people (birthday_id, user_id) VALUES (?, ?)').run(nobody.body.data.id, worker);
  const keepWorker = await call('PUT', `/${nobody.body.data.id}`, { name: 'All Household Edited' });
  assert.equal(keepWorker.status, 200);
  const resendWorker = await call('PUT', `/${nobody.body.data.id}`, { person_ids: [worker] });
  assert.equal(resendWorker.status, 200);

  // PUT without person_ids leaves assignments intact.
  const renamed = await call('PUT', `/${id}`, { name: 'Tante Bea Neu' });
  assert.equal(renamed.status, 200);
  assert.deepEqual(renamed.body.data.person_ids.slice().sort(asc), [alice, bob].sort(asc));

  // PUT with updated person_ids replaces both birthday_people and event_assignments.
  const replaced = await call('PUT', `/${id}`, { person_ids: [bob] });
  assert.equal(replaced.status, 200);
  assert.deepEqual(replaced.body.data.person_ids, [bob]);
  assert.deepEqual(
    db.prepare('SELECT user_id FROM event_assignments WHERE event_id = ?').pluck().all(eventId),
    [bob],
  );
  assert.deepEqual(
    db.prepare('SELECT user_id FROM event_assignments WHERE event_id = ?').pluck().all(nameDayEventId),
    [bob],
  );

  // PUT with empty array clears both birthday_people and event_assignments.
  const cleared = await call('PUT', `/${id}`, { person_ids: [] });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body.data.person_ids, []);
  assert.deepEqual(cleared.body.data.people, []);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM event_assignments WHERE event_id = ?').get(eventId).n,
    0,
  );

  // Deleting a user cascades out of birthday_people and event_assignments.
  await call('PUT', `/${id}`, { person_ids: [alice] });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM birthday_people WHERE birthday_id = ? AND user_id = ?').get(id, alice).n, 1);
  db.prepare('DELETE FROM users WHERE id = ?').run(alice);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM birthday_people WHERE birthday_id = ?').get(id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM event_assignments WHERE event_id = ?').get(eventId).n, 0);
});

test('a person taken off a birthday loses the reminder inherited from its event, not one of their own (#2233)', async () => {
  const add = (/** @type {string} */ name) => Number(db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', 'member')`).run(name, name).lastInsertRowid);
  const [cara, dan] = [add('bp_cara'), add('bp_dan')];
  for (const rest of [[dan], []]) {
    const created = await call('POST', '/', { name: 'Inherited', birth_date: '1971-04-02', person_ids: [cara, dan] });
    const { id, calendar_event_id: event } = created.body.data;
    const remind = db.prepare(`INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, assigned_from) VALUES ('event', ?, '2027-04-01T08:00:00Z', ?, ?)`);
    remind.run(event, cara, USER);
    remind.run(event, dan, null);
    await call('PUT', `/${id}`, { person_ids: rest });
    const left = db.prepare('SELECT created_by FROM reminders WHERE entity_type = \'event\' AND entity_id = ? AND created_by IN (?, ?)').pluck().all(event, cara, dan);
    assert.deepEqual(left, [dan], `left: ${JSON.stringify(rest)}`);
  }
});

test('a birthday that names nobody keeps the assignees set on its calendar event (#2233)', async () => {
  const created = await call('POST', '/', { name: 'Hand Assigned', birth_date: '1975-03-02' });
  const { id, calendar_event_id: eventId } = created.body.data;
  db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(eventId, Number(USER));
  const assigned = () => db.prepare('SELECT user_id FROM event_assignments WHERE event_id = ?').pluck().all(eventId);

  await call('GET', '/');
  assert.deepEqual(assigned(), [Number(USER)], 'the sync on GET leaves them alone');
  await call('PUT', `/${id}`, { name: 'Hand Assigned Edited', person_ids: [] });
  assert.deepEqual(assigned(), [Number(USER)], 'saving without ever naming anybody leaves them alone');
});

// Every GET syncs every birthday: a household setting is read per run, not per row.
test('GET /birthdays: the number of settings reads does not grow with the number of birthdays', async (t) => {
  const settingsReads = async () => {
    const prepare = db.prepare.bind(db);
    let count = 0;
    const spy = t.mock.method(db, 'prepare', (/** @type {string} */ sql) => {
      if (sql.includes('sync_config')) count += 1;
      return prepare(sql);
    });
    await call('GET', '/');
    spy.mock.restore();
    return count;
  };
  const add = (/** @type {string} */ name) => db.prepare(`INSERT INTO birthdays (name, birth_date, created_by) VALUES (?, '1990-05-05', ?)`).run(name, USER);
  add('Settings One');
  const few = await settingsReads();
  add('Settings Two');
  add('Settings Three');
  assert.equal(await settingsReads(), few);
});

test('GET /birthdays: events and reminders are not read one birthday at a time', async (t) => {
  await call('GET', '/');
  const prepare = db.prepare.bind(db);
  let perBirthday = 0;
  const spy = t.mock.method(db, 'prepare', (/** @type {string} */ sql) => {
    if (/FROM calendar_events WHERE id = \?|entity_id = \? AND created_by|FROM birthday_people WHERE birthday_id = \?|FROM event_assignments WHERE event_id = \?/.test(sql)) perBirthday += 1;
    return prepare(sql);
  });
  await call('GET', '/');
  spy.mock.restore();
  assert.equal(perBirthday, 0);
});
