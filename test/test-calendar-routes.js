/**
 * Test: Kalender-Routen-Schicht (Härtung)
 * Zweck: End-to-End über den echten Router (server/routes/calendar.js) - zuvor nur
 *        ~50% Zeilen / 37% fn abgedeckt, weil die bestehenden calendar-Tests
 *        (test-calendar.js u. a.) die Handler NICHT über HTTP aufrufen, sondern
 *        public-Helfer + SQL direkt prüfen. Diese Suite mountet den Router in einer
 *        echten express-App und ruft ihn per fetch mit injiziertem actor auf.
 *
 *        Substanz (alles netz-frei - Sync-Provider werden NUR über ihre
 *        requireAdmin-Gates + configured:false-Status berührt, nie über echtes Netz):
 *          - GET /            Datumsbereich, assigned_to/source-Filter, Sichtbarkeit
 *                             (#474, KEIN Admin-Bypass), Serien-Expansion, 400
 *          - GET /upcoming    Sortierung + serialisierte Form
 *          - GET /search      FTS-Treffer (Trigger-befüllt), leere Query, Sichtbarkeit,
 *                             wiederkehrender Treffer -> nächste Instanz
 *          - Status-Routen    google/apple/caldav/reminders getStatus ohne Config
 *          - requireAdmin     403 für Nicht-Admin auf allen Sync-Routen
 *          - Admin-Handler     netz-frei: external-calendars-Zuweisung (#459),
 *                             google/readonly, google/disconnect, apple/disconnect,
 *                             caldav/accounts-Liste + Validierungs-400s
 *          - subscriptions    Liste, POST-Validierung, PATCH/DELETE (404/403/Happy)
 *          - POST /import     ICS-String -> echte lokale Termine (401/400/201)
 *          - feed             getFeedToken/regenerate/setShowAssignees/clear
 *          - holidays         400-Validierung + leerer Bereich
 *          - GET /:id         404, Sichtbarkeit (privat -> auch Admin 404)
 *          - POST /           Validierung, Anhang->Dokument, Zuweisungen, Serie,
 *                             Sichtbarkeit, CalDAV/Google-Ziel
 *          - PUT /:id         partielle Updates, Anhang ersetzen/entfernen, COALESCE
 *                             der Sync-Ziele, user_modified bei externem Event
 *          - reset/exceptions ICS-Reset-Gate, EXDATE-Einzellöschung (#489) inkl.
 *                             Extern-Sperre + identischer Sichtbarkeit wie Serien
 *          - DELETE /:id      404 + 204
 *
 *        Systemuhr: GET / immer mit explizitem Fenster (2035); /upcoming per
 *        Zukunftsdaten (2098/2099) + relativer Ordnung; keine Kopplung an "heute".
 *        Geteilte :memory:-DB (pro Testdatei ein Prozess): Aggregat-Routen nutzen
 *        eindeutige Titel-/Suchmarker + Enthaltensein statt Gesamtzahl.
 * Ausführen: node --test test/test-calendar-routes.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';

const dbmod = await import('../server/db.js');
const { createCalendarApp } = await import('./calendar-app.js');
const {
  calendarOccurrenceDeleteTarget,
  calendarOccurrenceMutationTarget,
} = await import('../public/utils/recurrence-scope.ts');
const { expandRecurringEvents, loadEventExceptions } = await import('../server/services/calendar-events.js');
const { comparableEventTime } = await import('../server/services/event-interval.ts');
const db = dbmod.get();

// Die Standard-Personen eines Kalenders stehen seit #1897 in der Join-Tabelle
// (Migration 265); die alte Spalte liest niemand mehr. Eine verwaiste Person
// (Konto weg) laesst der Fremdschluessel nicht zu - sie entsteht hier wie in
// einer Datenbank ohne ihn (Restore, Altbestand), damit der JOIN auf users
// weiter geprueft ist.
function withCalendarDefault(calendarId, userId) {
  const id = Number(calendarId);
  db.prepare('DELETE FROM external_calendar_assignees WHERE calendar_id = ?').run(id);
  if (userId == null) return id;
  const orphan = !db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId);
  if (orphan) db.pragma('foreign_keys = OFF');
  try {
    db.prepare('INSERT INTO external_calendar_assignees (calendar_id, user_id) VALUES (?, ?)').run(id, userId);
  } finally {
    if (orphan) db.pragma('foreign_keys = ON');
  }
  return id;
}
const calendarDefaultOf = (source, externalId) => db.prepare(`
  SELECT a.user_id AS a FROM external_calendar_assignees a JOIN external_calendars ec ON ec.id = a.calendar_id
  WHERE ec.source = ? AND ec.external_id = ? ORDER BY a.position
`).get(source, externalId)?.a ?? null;

// ── Nutzer anlegen (IDs deterministisch ab 1: eigener Prozess je Testdatei) ──────
const ADMIN = { id: 1, role: 'admin' };
const MARIA = { id: 2, role: 'member' };
const TOM   = { id: 3, role: 'member' };
const ANON  = { id: null, role: 'member' };
db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('admin','Admin','x','admin')").run();
db.prepare("INSERT INTO users (username, display_name, password_hash, role, avatar_color) VALUES ('maria','Maria','x','member','#34C759')").run();
db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('tom','Tom','x','member')").run();

// ── App mit injizierter Auth (actor zur Request-Zeit gelesen) ────────────────────
let actor = ADMIN;
// createCalendarApp (test/calendar-app.js): echter Praefix, defaultEmptyBody und
// der zentrale Fehlerhandler, wie validateRequest() sie braucht (#2810).
const app = await createCalendarApp({
  mount: ['calendar'],
  jsonLimit: '10mb',
  auth: (req, _res, next) => {
    req.authUserId = actor.id;
    req.authRole = actor.role;
    // cookieSession: eine Sitzung, die neben einem API-Token mitkommt - requireAuth
    // setzt authUserId/authRole dann aus dem Token, req.session bleibt die Sitzung.
    req.session = actor.cookieSession ?? { userId: actor.id, role: actor.role };
    // Modulrechte und Token-Scope fuer die Dokumentenrecht-Faelle (#1358).
    req.sessionModuleAccess = actor.moduleAccess ?? null;
    req.authScopes = actor.authScopes ?? null;
    next();
  },
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}/api/v1/calendar`)));

test.after(() => server.close());

async function call(method, route, { actor: a = ADMIN, body } = {}) {
  actor = a;
  const headers = {};
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${route}`, { method, headers, body: payload });
  const ct = res.headers.get('content-type') || '';
  let json = null;
  if (ct.includes('application/json')) { try { json = await res.json(); } catch { /* leer */ } }
  return { status: res.status, body: json };
}

let seq = 0;
function insertEvent(fields = {}) {
  const f = {
    title: `EV-${++seq}`, description: null,
    start_datetime: '2035-03-10T09:00', end_datetime: null,
    created_by: 1, color: '#007AFF', icon: 'calendar', visibility: 'all',
    external_source: 'local', all_day: 0, recurrence_rule: null,
    subscription_id: null, calendar_ref_id: null, user_modified: 0,
    assigned_to: null, countdown: 0,
    attachment_name: null, attachment_mime: null, attachment_size: null,
    attachment_data: null, recurrence_parent_id: null, recurrence_id: null,
    overridden_fields: null,
    ...fields,
  };
  const r = db.prepare(`
    INSERT INTO calendar_events
      (title, description, start_datetime, end_datetime, created_by, color, icon, visibility,
       external_source, all_day, recurrence_rule, subscription_id, calendar_ref_id, user_modified,
       assigned_to, countdown, attachment_name, attachment_mime, attachment_size,
       attachment_data, recurrence_parent_id, recurrence_id, overridden_fields)
    VALUES (@title,@description,@start_datetime,@end_datetime,@created_by,@color,@icon,@visibility,
       @external_source,@all_day,@recurrence_rule,@subscription_id,@calendar_ref_id,@user_modified,
       @assigned_to,@countdown,@attachment_name,@attachment_mime,@attachment_size,
       @attachment_data,@recurrence_parent_id,@recurrence_id,@overridden_fields)
  `).run(f);
  return r.lastInsertRowid;
}
function assignEvent(eventId, userId) {
  db.prepare('INSERT OR IGNORE INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(eventId, userId);
}
const titles = (rows) => rows.map((e) => e.title);

// ════════════════════════════════════════════════════════════════════════════════
// GET / — Datumsbereich, Filter, Sichtbarkeit, Serien
// ════════════════════════════════════════════════════════════════════════════════

test('GET / — 400 bei ungültigem from/to', async () => {
  const res = await call('GET', '/?from=2035-3-1&to=xxxx');
  assert.equal(res.status, 400);
  // Seit #2810 die 400 des Schemas (`format: date`), mit dem Feld statt Satz.
  assert.equal(res.body.reason, 'validation');
  assert.equal(res.body.fields[0].path, 'query/from');
});

test('GET / — liefert Termine im Fenster (all-sichtbar)', async () => {
  insertEvent({ title: 'LIST-A', start_datetime: '2035-03-10T09:00' });
  insertEvent({ title: 'LIST-B', start_datetime: '2035-03-15T09:00' });
  const res = await call('GET', '/?from=2035-03-01&to=2035-03-31', { actor: MARIA });
  assert.equal(res.status, 200);
  assert.equal(res.body.from, '2035-03-01');
  const t = titles(res.body.data);
  assert.ok(t.includes('LIST-A') && t.includes('LIST-B'), 'beide all-Termine sichtbar');
});

test('GET / — private Termine anderer sind unsichtbar (#474, kein Admin-Bypass)', async () => {
  insertEvent({ title: 'PRIV-TOM', start_datetime: '2035-03-12T09:00', created_by: TOM.id, visibility: 'private' });
  const asMaria = await call('GET', '/?from=2035-03-01&to=2035-03-31', { actor: MARIA });
  assert.ok(!titles(asMaria.body.data).includes('PRIV-TOM'), 'Maria sieht Toms privaten Termin nicht');
  const asAdmin = await call('GET', '/?from=2035-03-01&to=2035-03-31', { actor: ADMIN });
  assert.ok(!titles(asAdmin.body.data).includes('PRIV-TOM'), 'Admin hat KEINEN Bypass');
  const asTom = await call('GET', '/?from=2035-03-01&to=2035-03-31', { actor: TOM });
  assert.ok(titles(asTom.body.data).includes('PRIV-TOM'), 'Tom sieht seinen eigenen privaten Termin');
});

test('GET / — assigned_to-Filter', async () => {
  const id = insertEvent({ title: 'ASSIGN-MARIA', start_datetime: '2035-03-18T09:00' });
  assignEvent(id, MARIA.id);
  const forMaria = await call('GET', '/?from=2035-03-01&to=2035-03-31&assigned_to=2', { actor: ADMIN });
  assert.ok(titles(forMaria.body.data).includes('ASSIGN-MARIA'));
  const forTom = await call('GET', '/?from=2035-03-01&to=2035-03-31&assigned_to=3', { actor: ADMIN });
  assert.ok(!titles(forTom.body.data).includes('ASSIGN-MARIA'), 'nicht in Toms Zuweisungen');
});

test('GET / — source-Filter grenzt auf external_source ein', async () => {
  insertEvent({ title: 'SRC-LOCAL', start_datetime: '2035-03-20T09:00', external_source: 'local' });
  const local = await call('GET', '/?from=2035-03-01&to=2035-03-31&source=local', { actor: ADMIN });
  assert.ok(titles(local.body.data).includes('SRC-LOCAL'));
  const google = await call('GET', '/?from=2035-03-01&to=2035-03-31&source=google', { actor: ADMIN });
  assert.ok(!titles(google.body.data).includes('SRC-LOCAL'), 'source=google blendet lokale aus');
});

test('GET / und /upcoming - die Erinnerungen einer Serie haengen an ihrem Beginn, nicht am letzten Vorkommen', async () => {
  const seriesStart = '2035-02-01T09:00:00';
  const masterId = Number(insertEvent({
    title: 'Anker Qzxanker',
    start_datetime: seriesStart,
    end_datetime: '2035-02-01T10:00:00',
    recurrence_rule: 'FREQ=WEEKLY',
  }));
  const overrideId = Number(insertEvent({
    title: 'Anker Qzxanker verschoben',
    start_datetime: '2035-03-16T11:00:00',
    end_datetime: '2035-03-16T12:00:00',
    recurrence_parent_id: masterId,
    recurrence_id: '2035-03-15T09:00:00',
    overridden_fields: '["title","start_datetime","end_datetime"]',
  }));
  db.prepare('INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)')
    .run(masterId, '2035-03-15T09:00:00');

  // Das Fenster beginnt NACH dem Beginn der Serie: der erste Platz steht nicht in
  // der Antwort, und mehrere Vorkommen liegen darin.
  const range = await call('GET', '/?from=2035-03-01&to=2035-03-31');
  assert.equal(range.status, 200);
  const rows = range.body.data.filter((event) => event.series_id === masterId);
  assert.ok(rows.filter((event) => event.id === masterId).length >= 3, 'mehrere Vorkommen im Fenster');
  assert.ok(rows.some((event) => event.id === overrideId), 'Override ohne eigene Erinnerungen im Fenster');
  for (const event of rows) {
    assert.equal(event.reminder_anchor_start, seriesStart, event.start_datetime);
    assert.equal(event.reminder_owner_id, masterId, event.start_datetime);
  }

  const upcomingId = Number(insertEvent({
    title: 'Anker Qzxkommend',
    start_datetime: '2000-01-05T09:00:00',
    end_datetime: '2000-01-05T10:00:00',
    recurrence_rule: 'FREQ=WEEKLY',
  }));
  const upcoming = await call('GET', '/upcoming?limit=20');
  assert.equal(upcoming.status, 200);
  const coming = upcoming.body.data.filter((event) => event.id === upcomingId);
  assert.ok(coming.length > 0, 'die Serie steht in der Antwort');
  for (const event of coming) {
    assert.notEqual(event.start_datetime, '2000-01-05T09:00:00');
    assert.equal(event.reminder_anchor_start, '2000-01-05T09:00:00', event.start_datetime);
  }

  // Die Suche nennt das naechste Vorkommen ab heute, also ein expandiertes.
  const past = new Date();
  past.setUTCDate(past.getUTCDate() - 60);
  const searchStart = `${past.toISOString().slice(0, 10)}T09:00:00`;
  const searchId = Number(insertEvent({
    title: 'Anker Qzxsuche',
    start_datetime: searchStart,
    recurrence_rule: 'FREQ=WEEKLY',
  }));
  const search = await call('GET', '/search?q=Qzxsuche');
  assert.equal(search.status, 200);
  const found = search.body.data.find((event) => event.id === searchId);
  assert.ok(found, 'die Serie steht im Suchergebnis');
  assert.notEqual(found.start_datetime, searchStart);
  assert.equal(found.reminder_anchor_start, searchStart);
});

test('GET / — wiederkehrende Serie wird in Instanzen expandiert', async () => {
  insertEvent({ title: 'SERIE-DAILY', start_datetime: '2035-03-05T09:00', recurrence_rule: 'FREQ=DAILY;COUNT=3' });
  const res = await call('GET', '/?from=2035-03-01&to=2035-03-31', { actor: ADMIN });
  const count = res.body.data.filter((e) => e.title === 'SERIE-DAILY').length;
  assert.equal(count, 3, 'COUNT=3 erzeugt genau 3 Instanzen im Fenster');
});

// ════════════════════════════════════════════════════════════════════════════════
// GET /upcoming
// ════════════════════════════════════════════════════════════════════════════════

test('GET /upcoming — chronologisch sortiert, limit-geklemmt, serialisiert', async () => {
  insertEvent({ title: 'UPC-A', start_datetime: '2044-01-01T09:00' });
  insertEvent({ title: 'UPC-B', start_datetime: '2044-02-01T09:00' });
  // limit funktional: exakt 3 angefordert -> höchstens 3 (Akkumulation der DB
  // macht Enthaltensein-Assertions auf die 2098er unzuverlässig; stattdessen die
  // Handler-Invarianten prüfen: Klemmung, aufsteigende Sortierung, Serialisierung).
  const res = await call('GET', '/upcoming?limit=3', { actor: ADMIN });
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body.data), 'Array');
  assert.ok(res.body.data.length <= 3, 'limit=3 klemmt');
  const starts = res.body.data.map((e) => e.start_datetime);
  const sorted = [...starts].sort((a, b) => String(a).localeCompare(String(b)));
  assert.deepEqual(starts, sorted, 'aufsteigend nach start_datetime');
  if (res.body.data.length) {
    assert.ok(Array.isArray(res.body.data[0].assigned_users), 'serialisiert (assigned_users-Array)');
  }
  // Klemmung auf Maximum 20 auch bei überhöhtem limit.
  const capped = await call('GET', '/upcoming?limit=999', { actor: ADMIN });
  assert.ok(capped.body.data.length <= 20, 'limit-Clamp <= 20');
});

// ════════════════════════════════════════════════════════════════════════════════
// GET /search
// ════════════════════════════════════════════════════════════════════════════════

test('GET /search — leere Query liefert leeres Resultat', async () => {
  const res = await call('GET', '/search?q=', { actor: ADMIN });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { data: [], total: 0 });
});

test('GET /search — findet Termin über FTS-Index (Trigger-befüllt)', async () => {
  insertEvent({ title: 'Zahnkontrolle Xyzzykosh', start_datetime: '2035-05-01T09:00' });
  const res = await call('GET', '/search?q=Xyzzykosh', { actor: ADMIN });
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 1);
  assert.equal(res.body.data[0].title, 'Zahnkontrolle Xyzzykosh');
});

test('GET /search — findet Wortteile wie die globale Suche (#471, Re-Critique 2026-09-27)', async () => {
  insertEvent({ title: 'Kinderzahnarzt Vrombel', start_datetime: '2035-05-03T09:00' });
  const res = await call('GET', '/search?q=zahnarzt', { actor: ADMIN });
  assert.equal(res.status, 200);
  assert.ok(res.body.data.some((e) => e.title === 'Kinderzahnarzt Vrombel'), 'zahnarzt -> Kinderzahnarzt');
});

test('GET /search — respektiert Sichtbarkeit (privat fremd nicht auffindbar)', async () => {
  insertEvent({ title: 'Geheimtermin Qwobbler', start_datetime: '2035-05-02T09:00', created_by: TOM.id, visibility: 'private' });
  const asMaria = await call('GET', '/search?q=Qwobbler', { actor: MARIA });
  assert.equal(asMaria.body.total, 0, 'Maria findet Toms privaten Termin nicht');
  const asTom = await call('GET', '/search?q=Qwobbler', { actor: TOM });
  assert.equal(asTom.body.total, 1, 'Tom findet seinen eigenen');
});

test('GET /search — wiederkehrender Treffer wird auf kommende Instanz aufgelöst', async () => {
  // Serienstart in der Vergangenheit, damit die "nächste Instanz ab heute" echt vom
  // Serienstart abweicht (sonst fiele expandRecurringEvents auf den Master zurück).
  // YEARLY hält das MM-DD-Raster (15.04.) uhr-robust; nur das Jahr rückt vor.
  insertEvent({ title: 'Steuertermin Plimb', start_datetime: '2015-04-15T18:00', recurrence_rule: 'FREQ=YEARLY' });
  const res = await call('GET', '/search?q=Plimb', { actor: ADMIN });
  assert.equal(res.body.total, 1);
  const resolved = res.body.data[0].start_datetime;
  assert.match(resolved, /-04-15T18:00/, 'bleibt im jährlichen 15.-April-Raster');
  assert.notEqual(resolved.slice(0, 4), '2015', 'nicht mehr der Serienstart, sondern eine kommende Instanz');
  assert.ok(parseInt(resolved.slice(0, 4), 10) > 2015, 'aufgelöstes Jahr liegt nach dem Serienstart');
});

// Die globale Suche und die Kalendersuche zeigen eine Serie an ihrem naechsten
// Termin im SELBEN Fenster (#1607): eine zweite Fensterrechnung in der Route
// liefe beim naechsten Umbau auseinander, und dieselbe Serie stuende wieder an
// zwei Tagen. Zwei Serien an der Kante: die eine trifft den letzten Tag des
// Fensters, die andere den Tag danach (dann bleibt der Serienstart stehen).
test('GET /search und die globale Suche nehmen dasselbe Fenster (#1607)', async () => {
  const { eventSearchWindow } = await import('../server/services/search-events.ts');
  const { runSearch } = await import('../server/services/search.js');
  const { shiftDateKey } = await import('../server/utils/timezone.js');
  const { from, to } = eventSearchWindow(db);
  const span = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
  const start = shiftDateKey(from, -1);
  const drinnen = insertEvent({ title: 'Fensterkante Qzxfenster drinnen', start_datetime: start, all_day: 1,
    recurrence_rule: `FREQ=DAILY;INTERVAL=${span + 1}` });
  const draussen = insertEvent({ title: 'Fensterkante Qzxfenster draussen', start_datetime: start, all_day: 1,
    recurrence_rule: `FREQ=DAILY;INTERVAL=${span + 2}` });
  try {
    const route = await call('GET', '/search?q=Qzxfenster', { actor: ADMIN });
    const global = runSearch(db, 'Qzxfenster', ADMIN.id).events;
    /** @param {any[]} rows @param {number | bigint} id */
    const day = (rows, id) => rows.find((e) => e.id === Number(id))?.start_datetime.slice(0, 10);
    assert.equal(day(route.body.data, drinnen), to, 'Kalendersuche: der letzte Tag des Fensters zaehlt mit');
    assert.equal(day(route.body.data, draussen), start, 'Kalendersuche: ausserhalb bleibt der Serienstart');
    assert.equal(day(global, drinnen), day(route.body.data, drinnen), 'beide Suchen zeigen die Serie am selben Tag');
    assert.equal(day(global, draussen), day(route.body.data, draussen), 'beide Suchen lassen die Serie gleich stehen');
  } finally {
    db.prepare('DELETE FROM calendar_events WHERE id IN (?, ?)').run(drinnen, draussen);
  }
});

test('range, upcoming, calendar search and detail share linked occurrence resolution', async () => {
  const dateKey = (days) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const originalDate = dateKey(5);
  const movedDate = dateKey(8);
  const masterId = Number(insertEvent({
    title: 'Reader master title',
    description: 'Old inherited description',
    start_datetime: `${originalDate}T09:00:00`,
    end_datetime: `${originalDate}T10:00:00`,
    recurrence_rule: 'FREQ=DAILY;COUNT=4',
    assigned_to: MARIA.id,
  }));
  assignEvent(masterId, MARIA.id);
  const childId = Number(insertEvent({
    title: 'Reader override Qzxreader',
    description: 'Stale child description',
    start_datetime: `${movedDate}T11:00:00`,
    end_datetime: `${movedDate}T12:00:00`,
    assigned_to: TOM.id,
    visibility: 'assignees',
    countdown: 1,
    attachment_name: 'occurrence.txt',
    attachment_mime: 'text/plain',
    attachment_size: 4,
    attachment_data: Buffer.from('move').toString('base64'),
    recurrence_parent_id: masterId,
    recurrence_id: originalDate,
    overridden_fields: '["title","start_datetime","end_datetime","assignments","visibility","countdown","attachment","reminders"]',
  }));
  assignEvent(childId, TOM.id);
  db.prepare(`
    INSERT INTO calendar_event_exceptions (event_id, exception_date)
    VALUES (?, ?)
  `).run(masterId, originalDate);
  db.prepare('UPDATE calendar_events SET description = ? WHERE id = ?')
    .run('Current inherited description', masterId);

  const assertResolved = (event, source) => {
    assert.ok(event, `${source}: moved child missing`);
    assert.equal(event.id, childId, `${source}: concrete child identity`);
    assert.equal(event.title, 'Reader override Qzxreader', `${source}: overridden title`);
    assert.equal(event.description, 'Current inherited description', `${source}: inherited description`);
    assert.equal(event.start_datetime, `${movedDate}T11:00:00`, `${source}: moved start`);
    assert.equal(event.series_id, masterId, `${source}: series identity`);
    assert.equal(event.recurrence_id, originalDate, `${source}: original slot identity`);
    assert.equal(event.is_occurrence_override, true, `${source}: override marker`);
    assert.equal(event.assignment_owner_id, childId, `${source}: assignment owner`);
    assert.equal(event.attachment_owner_id, childId, `${source}: attachment owner`);
    assert.equal(event.reminder_owner_id, childId, `${source}: reminder owner`);
    assert.equal(event.reminder_anchor_start, `${movedDate}T11:00:00`, `${source}: reminder anchor`);
    assert.deepEqual(event.assigned_users.map((user) => Number(user.id)), [TOM.id], `${source}: assignment projection`);
    assert.equal(event.attachment_data, 'data:text/plain;base64,bW92ZQ==', `${source}: attachment projection`);
  };

  const range = await call('GET', `/?from=${originalDate}&to=${movedDate}`, { actor: TOM });
  assert.equal(range.status, 200);
  const rangeChild = range.body.data.find((event) => event.id === childId);
  assertResolved(rangeChild, 'range');
  assert.equal(rangeChild.creator_name, 'Admin', 'range: creator projection');
  assert.equal(range.body.data.some((event) => event.id === masterId
    && event.recurrence_id === originalDate), false, 'range: original EXDATE slot stays suppressed');

  const upcoming = await call('GET', '/upcoming?limit=20', { actor: TOM });
  assert.equal(upcoming.status, 200);
  assertResolved(upcoming.body.data.find((event) => event.id === childId), 'upcoming');

  const search = await call('GET', '/search?q=Qzxreader', { actor: TOM });
  assert.equal(search.status, 200);
  assert.equal(search.body.total, 1);
  assertResolved(search.body.data[0], 'calendar search');
  assert.equal(search.body.data[0].creator_name, 'Admin', 'calendar search: creator projection');

  const detail = await call('GET', `/${childId}`, { actor: TOM });
  assert.equal(detail.status, 200);
  assertResolved(detail.body.data, 'detail');
  assert.equal(detail.body.data.creator_name, 'Admin', 'detail: creator projection');
});

// ════════════════════════════════════════════════════════════════════════════════
// Status-Routen (netz-frei, ohne Config)
// ════════════════════════════════════════════════════════════════════════════════

test('GET /google/status — configured:false ohne Config', async () => {
  const res = await call('GET', '/google/status', { actor: MARIA });
  assert.equal(res.status, 200);
  assert.equal(res.body.configured, false);
  assert.equal(res.body.connected, false);
});

test('GET /google/status — nennt fehlende Variablen, nie ihre Werte (#2221)', async () => {
  const keys = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    process.env.GOOGLE_CLIENT_ID = 'client-id-geheim-123';
    process.env.GOOGLE_CLIENT_SECRET = 'client-secret-geheim-456';
    delete process.env.GOOGLE_REDIRECT_URI;
    const res = await call('GET', '/google/status', { actor: ADMIN });
    assert.equal(res.status, 200);
    assert.equal(res.body.configured, false);
    assert.deepEqual(res.body.missingEnv, ['GOOGLE_REDIRECT_URI'], 'nur der Name der fehlenden Variable');
    assert.equal(res.body.redirectUri, null);
    assert.doesNotMatch(JSON.stringify(res.body), /geheim/, 'kein Wert einer gesetzten Variable');

    process.env.GOOGLE_REDIRECT_URI = 'https://home.example.net/api/v1/calendar/google/callback';
    const done = await call('GET', '/google/status', { actor: ADMIN });
    assert.equal(done.body.configured, true);
    assert.deepEqual(done.body.missingEnv, []);
    assert.equal(done.body.redirectUri, 'https://home.example.net/api/v1/calendar/google/callback');
    assert.doesNotMatch(JSON.stringify(done.body), /geheim/);
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});

// Phase 0, Abschnitt H: fehlende Konfiguration ist ein eigener Fall mit festem
// Satz - nicht der Text des Dienstes, der Variablen und Pfade nennt.
test('Outlook und Google ohne Konfiguration: eigener Fall, fester Satz, kein Rohtext', async () => {
  const keys = ['MS_CLIENT_ID', 'MS_CLIENT_SECRET', 'MS_REDIRECT_URI'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    for (const [method, path] of [['GET', '/outlook/accounts'], ['POST', '/outlook/sync'], ['GET', '/outlook/accounts/1/calendars']]) {
      const res = await call(method, path, { actor: ADMIN });
      assert.equal(res.status, 503, `${method} ${path}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.reason, 'outlook_not_configured', `${method} ${path}`);
      assert.doesNotMatch(JSON.stringify(res.body), /MS_CLIENT|\[Outlook\]/, `${method} ${path}: kein Text des Dienstes`);
    }
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
  const google = await call('GET', '/google/calendars', { actor: ADMIN });
  assert.equal(google.status, 409, JSON.stringify(google.body));
  assert.equal(google.body.reason, 'google_not_configured');
  assert.doesNotMatch(JSON.stringify(google.body), /GOOGLE_|\[Google\]/);
});

test('GET /apple/status — configured:false ohne Config', async () => {
  const res = await call('GET', '/apple/status', { actor: MARIA });
  assert.equal(res.status, 200);
  assert.equal(res.body.configured, false);
});

test('GET /caldav/status + /caldav/reminders/status — leere Konten', async () => {
  const s = await call('GET', '/caldav/status', { actor: MARIA });
  assert.equal(s.status, 200);
  assert.equal(s.body.data.totalAccounts, 0);
  const r = await call('GET', '/caldav/reminders/status', { actor: MARIA });
  assert.equal(r.status, 200);
  assert.ok(r.body.data);
});

// ════════════════════════════════════════════════════════════════════════════════
// requireAdmin-Gates — Nicht-Admin 403 auf allen Sync-Routen
// ════════════════════════════════════════════════════════════════════════════════

test('Sync-Routen: Nicht-Admin erhält 403 (requireAdmin-Gate)', async () => {
  const guarded = [
    ['POST', '/google/sync'], ['GET', '/google/calendars'], ['PATCH', '/google/calendars'],
    ['PUT', '/google/readonly'], ['PATCH', '/external-calendars'], ['DELETE', '/google/disconnect'],
    ['POST', '/apple/sync'], ['POST', '/apple/connect'], ['DELETE', '/apple/disconnect'],
    ['POST', '/caldav/accounts'], ['GET', '/caldav/accounts'], ['PUT', '/caldav/accounts/1'],
    ['DELETE', '/caldav/accounts/1'], ['GET', '/caldav/accounts/1/calendars'],
    ['PATCH', '/caldav/accounts/1/calendars'], ['POST', '/caldav/sync'],
    ['GET', '/caldav/accounts/1/reminder-lists'], ['PATCH', '/caldav/accounts/1/reminder-lists'],
    ['POST', '/caldav/reminders/sync'],
    ['GET', '/external-calendars/default-assignee-backfill'],
    ['POST', '/external-calendars/default-assignee-backfill'],
  ];
  for (const [method, route] of guarded) {
    // Kein Body: requireAdmin greift vor dem Body-Parsing, und fetch verbietet
    // einen Body bei GET.
    const res = await call(method, route, { actor: MARIA });
    assert.equal(res.status, 403, `${method} ${route} -> 403 für Nicht-Admin`);
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// Admin-Handler, netz-frei
// ════════════════════════════════════════════════════════════════════════════════

test('PATCH /external-calendars — Validierung + 404 (nicht synchronisiert)', async () => {
  assert.equal((await call('PATCH', '/external-calendars', { body: { source: 'x', external_id: 'a', default_assignee_user_ids: [] } })).status, 400);
  assert.equal((await call('PATCH', '/external-calendars', { body: { source: 'google', external_id: '', default_assignee_user_ids: [] } })).status, 400);
  assert.equal((await call('PATCH', '/external-calendars', { body: { source: 'google', external_id: 'c1', default_assignee_user_id: 'abc' } })).status, 400);
  assert.equal((await call('PATCH', '/external-calendars', { body: { source: 'google', external_id: 'c1', default_assignee_user_id: 999 } })).status, 400);
  const notSynced = await call('PATCH', '/external-calendars', { body: { source: 'google', external_id: 'never-synced', default_assignee_user_id: 2 } });
  assert.equal(notSynced.status, 404);
});

test('PATCH /external-calendars — setzt Standard-Zuweisung (#459)', async () => {
  db.prepare("INSERT INTO external_calendars (source, external_id, name) VALUES ('google','cal-xyz','My Cal')").run();
  const res = await call('PATCH', '/external-calendars', { body: { source: 'google', external_id: 'cal-xyz', default_assignee_user_id: 2 } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.default_assignee_user_id, 2);
  assert.equal(calendarDefaultOf('google', 'cal-xyz'), 2);
  assert.deepEqual(res.body.data.default_assignee_user_ids, [2]);
  // null wieder entfernen
  const cleared = await call('PATCH', '/external-calendars', { body: { source: 'google', external_id: 'cal-xyz', default_assignee_user_id: null } });
  assert.equal(cleared.body.data.default_assignee_user_id, null);
});

// ────────────────────────────────────────────────────────────────────────────
// #730: Die Zuweisung war genau so lange nicht setzbar, wie sie etwas bewirkt
// hätte. Der Picker erschien erst, wenn die external_calendars-Zeile existierte
// - und die entstand beim ersten Sync, also nachdem der erste Schwung Termine
// bereits ohne Zuweisung hereingekommen war.
// ────────────────────────────────────────────────────────────────────────────

test('PATCH /external-calendars — legt die Zeile für einen bekannten, noch nicht synchronisierten Kalender an (#730)', async () => {
  // So weit ist der Nutzer, wenn er den Haken setzt: Der Kalender steht in der
  // Auswahlliste seines Kontos, synchronisiert wurde er noch nicht.
  db.prepare(`
    INSERT INTO caldav_accounts (name, caldav_url, username, password)
    VALUES ('Mailbox', 'https://dav.example/', 'u', 'p')
  `).run();
  db.prepare(`
    INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, calendar_color, enabled)
    VALUES ((SELECT id FROM caldav_accounts WHERE name = 'Mailbox'), 'https://dav.example/privat/', 'Privat', '#4A90E2', 1)
  `).run();

  try {
    const res = await call('PATCH', '/external-calendars', {
      body: { source: 'caldav', external_id: 'https://dav.example/privat/', default_assignee_user_id: 2 },
    });
    assert.equal(res.status, 200, 'vorher antwortete der Server hier mit 404');

    const row = db.prepare(
      "SELECT name FROM external_calendars WHERE source='caldav' AND external_id='https://dav.example/privat/'"
    ).get();
    assert.equal(calendarDefaultOf('caldav', 'https://dav.example/privat/'), 2);
    assert.equal(row.name, 'Privat', 'der Name kommt aus der Auswahlliste, nicht aus dem Request');
  } finally {
    // Die Datenbank wird über die ganze Datei geteilt, und ein Nachbartest
    // erwartet die Kontenliste leer. Aufräumen statt Reihenfolge annehmen.
    db.prepare("DELETE FROM external_calendars WHERE external_id = 'https://dav.example/privat/'").run();
    db.prepare("DELETE FROM caldav_calendar_selection WHERE calendar_url = 'https://dav.example/privat/'").run();
    db.prepare("DELETE FROM caldav_accounts WHERE name = 'Mailbox'").run();
  }
});

test('PATCH /external-calendars — ein unbekannter Kalender bleibt 404 (#730)', async () => {
  // Die Schranke zum Test darüber: Die Zeile entsteht nur für einen Kalender,
  // den ein verbundenes Konto tatsächlich anbietet. Sonst legte jeder Aufruf
  // beliebige Zeilen an.
  const res = await call('PATCH', '/external-calendars', {
    body: { source: 'caldav', external_id: 'https://dav.example/fremd/', default_assignee_user_id: 2 },
  });
  assert.equal(res.status, 404);
});

// ────────────────────────────────────────────────────────────────────────────
// #1154: Die Standard-Zuweisung wirkt nur auf NEU importierte Termine. Das
// Nachtragen füllt die schon importierten - aber nur die, die noch niemandem
// gehören. Jede Zeile unten ist ein Fall, der UNVERÄNDERT bleiben muss, und
// jeder hängt an genau einer Klausel der Abfrage: fällt die Klausel, wird
// genau dieser Fall gefüllt und der Test rot.
// ────────────────────────────────────────────────────────────────────────────

test('default-assignee-backfill - füllt nur unzugewiesene Termine aus Kalendern mit Standard-Zuweisung (#1154)', async () => {
  const route = '/external-calendars/default-assignee-backfill';
  const calendar = (source, externalId, assignee) => withCalendarDefault(db.prepare(`
    INSERT INTO external_calendars (source, external_id, name)
    VALUES (?, ?, 'Backfill')
  `).run(source, externalId).lastInsertRowid, assignee);
  const event = (title, { refId = null, subId = null, source = null, assignedTo = null, rows = [], visibility = 'all', documentId = null, targetGoogle = null, targetCaldav = null, ownUid = false } = {}) => {
    const id = db.prepare(`
      INSERT INTO calendar_events
        (title, start_datetime, created_by, external_source, calendar_ref_id, subscription_id, assigned_to,
         visibility, attachment_document_id)
      VALUES (?, '2035-03-01T10:00', ?, ?, ?, ?, ?, ?, ?)
    `).run(title, ADMIN.id, source ?? (subId ? 'ics' : refId ? 'caldav' : 'local'), refId, subId, assignedTo,
      visibility, documentId).lastInsertRowid;
    db.prepare('UPDATE calendar_events SET target_google_calendar_id = ?, target_caldav_calendar_url = ?, external_calendar_id = ? WHERE id = ?')
      .run(targetGoogle, targetCaldav, ownUid ? `oikos-${id}@oikos.local` : null, id);
    for (const uid of rows) {
      db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(id, uid);
    }
    return id;
  };
  const assignment = (id) => ({
    assignedTo: db.prepare('SELECT assigned_to AS a FROM calendar_events WHERE id = ?').get(id).a,
    users: db.prepare('SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id').all(id).map((r) => r.user_id),
  });

  // Die Datenbank teilen sich alle Tests der Datei: gemessen wird der Zuwachs.
  const before = (await call('GET', route)).body.data.count;

  const caldav  = calendar('caldav', 'https://dav.example/backfill-a/', MARIA.id);
  const google  = calendar('google', 'backfill-google', TOM.id);
  const plain   = calendar('caldav', 'https://dav.example/backfill-b/', null);
  const orphan  = calendar('caldav', 'https://dav.example/backfill-c/', 99999);
  const apple   = calendar('apple', 'https://icloud.example/backfill/', MARIA.id);
  const subId = db.prepare(`
    INSERT INTO ics_subscriptions (name, url, color, created_by, shared)
    VALUES ('Backfill', 'https://x/backfill.ics', '#123456', 1, 1)
  `).run().lastInsertRowid;
  db.prepare('INSERT INTO ics_subscription_assignees (subscription_id, user_id) VALUES (?, ?)').run(subId, MARIA.id);

  // Ein eingeschränkter Anhang: die neue Person muss ihn danach auch öffnen dürfen.
  const documentId = db.prepare(`
    INSERT INTO family_documents (name, original_name, mime_type, file_size, content_data, visibility, created_by)
    VALUES ('bf-anhang', 'bf-anhang.txt', 'text/plain', 1, 'x', 'restricted', ?)
  `).run(ADMIN.id).lastInsertRowid;

  const ids = {
    emptyCaldav:  event('bf-empty-caldav', { refId: caldav, visibility: 'assignees', documentId }),
    emptyGoogle:  event('bf-empty-google', { refId: google, source: 'google' }),
    // Lokal abgekoppelt (retireLegacyInstances): calendar_ref_id bleibt stehen,
    // der Termin gehört aber nicht mehr dem Kalender.
    detached:     event('bf-detached', { refId: google, source: 'local' }),
    // Lokal angelegt und HINAUSGEPUSHT: der Outbound stempelt dieselben Spalten
    // wie ein Import, hinterlässt aber sein Ziel oder die eigene UID.
    pushedGoogle: event('bf-pushed-google', { refId: google, source: 'google', targetGoogle: 'backfill-google' }),
    pushedCaldav: event('bf-pushed-caldav', { refId: caldav, targetCaldav: 'https://dav.example/backfill-a/', ownUid: true }),
    pushedApple:  event('bf-pushed-apple', { refId: apple, source: 'apple', ownUid: true }),
    // Vor Migration 47 lud der Google-Outbound lokale Termine OHNE Ziel hoch.
    legacyGoogle: event('bf-legacy-google', { refId: google, source: 'google' }),
    // Von Hand zugewiesen: beide Spalten gesetzt.
    manual:       event('bf-manual', { refId: caldav, assignedTo: ADMIN.id, rows: [ADMIN.id] }),
    // Nur eine der beiden Spalten - jede für sich zählt als Zuweisung.
    rowsOnly:     event('bf-rows-only', { refId: caldav, rows: [TOM.id] }),
    primaryOnly:  event('bf-primary-only', { refId: caldav, assignedTo: TOM.id }),
    noMapping:    event('bf-no-mapping', { refId: plain }),
    orphanPerson: event('bf-orphan', { refId: orphan }),
    local:        event('bf-local'),
    icsFeed:      event('bf-ics', { subId }),
  };
  db.prepare('UPDATE calendar_events SET created_at = ? WHERE id = ?').run('2000-01-01T00:00:00Z', ids.legacyGoogle);
  // Die Erinnerung des Anlegers wandert mit der Zuweisung zur neuen Person (#921).
  db.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event', ?, '2035-03-01T09:00:00', ?)
  `).run(ids.emptyCaldav, ADMIN.id);
  // Eine VERGANGENE Erinnerung: nachgetragen darf sie nicht sofort zugestellt werden.
  db.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event', ?, '2020-01-01T09:00:00', ?)
  `).run(ids.emptyCaldav, ADMIN.id);
  // Nur eine vergangene Erinnerung: gar keine Verteilung.
  db.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event', ?, '2020-01-01T09:00:00', ?)
  `).run(ids.emptyGoogle, ADMIN.id);

  try {
    const counted = await call('GET', route);
    assert.equal(counted.status, 200);
    assert.equal(counted.body.data.count, before + 2, 'gezählt werden nur die zwei leeren Termine');

    // Ohne bestaetigte Zahl nichts, mit veralteter Zahl 409 - und in beiden Faellen bleibt alles, wie es ist.
    assert.equal((await call('POST', route, { body: {} })).status, 400);
    const stale = await call('POST', route, { body: { expected_count: before + 1 } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.data.count, before + 2, 'die 409 nennt die aktuelle Zahl');
    assert.deepEqual(assignment(ids.emptyCaldav), { assignedTo: null, users: [] }, 'eine veraltete Rueckfrage fuellt nichts');

    const applied = await call('POST', route, { body: { expected_count: before + 2 } });
    assert.equal(applied.status, 200);
    assert.equal(applied.body.data.assigned, before + 2);

    assert.deepEqual(assignment(ids.emptyCaldav), { assignedTo: MARIA.id, users: [MARIA.id] });
    assert.deepEqual(assignment(ids.emptyGoogle), { assignedTo: TOM.id, users: [TOM.id] }, 'jeder Kalender füllt mit SEINER Person');
    assert.deepEqual(assignment(ids.detached), { assignedTo: null, users: [] }, 'abgekoppelte Vorkommen gehören nicht mehr dazu');
    assert.deepEqual(assignment(ids.pushedGoogle), { assignedTo: null, users: [] }, 'nach Google gepusht: Ziel bleibt stehen');
    assert.deepEqual(assignment(ids.pushedCaldav), { assignedTo: null, users: [] }, 'nach CalDAV gepusht: Ziel und eigene UID');
    assert.deepEqual(assignment(ids.pushedApple), { assignedTo: null, users: [] }, 'nach iCloud gepusht: eigene UID');
    assert.deepEqual(assignment(ids.legacyGoogle), { assignedTo: null, users: [] }, 'Google-Termin von vor Migration 47 bleibt aussen vor');
    assert.deepEqual(db.prepare(`
      SELECT remind_at, dismissed FROM reminders
      WHERE entity_type = 'event' AND entity_id = ? AND created_by = ? ORDER BY remind_at
    `).all(ids.emptyCaldav, MARIA.id).map((r) => ({ ...r })), [
      { remind_at: '2020-01-01T09:00:00', dismissed: 1 },
      { remind_at: '2035-03-01T09:00:00', dismissed: 0 },
    ], 'die kuenftige Erinnerung ist mitgewandert, die vergangene gilt als verworfen');
    assert.equal(db.prepare(`
      SELECT COUNT(*) AS n FROM reminders WHERE entity_type = 'event' AND entity_id = ? AND created_by = ?
    `).get(ids.emptyGoogle, TOM.id).n, 0, 'nur vergangene Erinnerungen: nichts verteilt');
    assert.deepEqual(db.prepare('SELECT user_id FROM family_document_access WHERE document_id = ?')
      .all(documentId).map((r) => r.user_id), [MARIA.id], 'der Anhang ist für die neue Person offen');
    assert.deepEqual(assignment(ids.manual), { assignedTo: ADMIN.id, users: [ADMIN.id] }, 'die Hand gewinnt');
    assert.deepEqual(assignment(ids.rowsOnly), { assignedTo: null, users: [TOM.id] });
    assert.deepEqual(assignment(ids.primaryOnly), { assignedTo: TOM.id, users: [] });
    assert.deepEqual(assignment(ids.noMapping), { assignedTo: null, users: [] });
    assert.deepEqual(assignment(ids.orphanPerson), { assignedTo: null, users: [] }, 'verwaiste Person wird nicht eingetragen');
    assert.deepEqual(assignment(ids.local), { assignedTo: null, users: [] });
    assert.deepEqual(assignment(ids.icsFeed), { assignedTo: null, users: [] }, 'ICS-Abos gehören nicht dazu');

    // Einmalig heisst auch: ein zweiter Lauf findet nichts mehr.
    assert.equal((await call('GET', route)).body.data.count, 0);
    assert.equal((await call('POST', route, { body: { expected_count: 0 } })).body.data.assigned, 0);
  } finally {
    db.prepare(`DELETE FROM reminders WHERE entity_type = 'event' AND entity_id IN (${Object.values(ids).join(',')})`).run();
    db.prepare(`DELETE FROM calendar_events WHERE id IN (${Object.values(ids).join(',')})`).run();
    db.prepare('DELETE FROM family_documents WHERE id = ?').run(documentId);
    db.prepare('DELETE FROM ics_subscriptions WHERE id = ?').run(subId);
    db.prepare('DELETE FROM external_calendars WHERE id IN (?, ?, ?, ?, ?)').run(caldav, google, plain, orphan, apple);
  }
});

test('default-assignee-backfill - die Bestätigung bindet die Menge, nicht nur ihre Größe (#1171)', async () => {
  const route = '/external-calendars/default-assignee-backfill';
  const refId = withCalendarDefault(db.prepare(`
    INSERT INTO external_calendars (source, external_id, name)
    VALUES ('caldav', 'https://dav.example/backfill-token/', 'Token')
  `).run().lastInsertRowid, TOM.id);
  const mk = (title) => db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, created_by, external_source, calendar_ref_id)
    VALUES (?, '2035-06-01T10:00', ?, 'caldav', ?)
  `).run(title, ADMIN.id, refId).lastInsertRowid;
  const who = (id) => db.prepare('SELECT assigned_to AS a FROM calendar_events WHERE id = ?').get(id).a;
  const first = mk('bf-token-first');
  const ids = [first];
  try {
    const counted = (await call('GET', route)).body.data;
    assert.match(counted.token, /^[0-9a-f]{64}$/);

    // Gleiche Größe, andere Menge: ein Termin wird von Hand zugewiesen, ein neuer Import nimmt seinen Platz ein.
    db.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ?').run(MARIA.id, first);
    db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(first, MARIA.id);
    const arrived = mk('bf-token-arrived');
    ids.push(arrived);
    assert.equal((await call('GET', route)).body.data.count, counted.count, 'die Zahl allein sieht den Tausch nicht');

    const swapped = await call('POST', route, { body: { expected_count: counted.count, expected_token: counted.token } });
    assert.equal(swapped.status, 409, 'ein getauschter Termin ist eine andere Menge');
    assert.equal(swapped.body.data.count, counted.count);
    assert.notEqual(swapped.body.data.token, counted.token, 'die 409 nennt das aktuelle Token');
    assert.equal(who(arrived), null, 'ein nicht bestaetigter Termin bleibt unzugewiesen');

    // Dieselben Termine, andere Person: eine umgestellte Standard-Zuweisung ist ebenfalls eine andere Menge.
    const recounted = (await call('GET', route)).body.data;
    withCalendarDefault(refId, MARIA.id);
    const reassigned = await call('POST', route, { body: { expected_count: recounted.count, expected_token: recounted.token } });
    assert.equal(reassigned.status, 409, 'bestaetigt war Tom, nicht Maria');
    assert.equal(who(arrived), null);

    // Ein Token, das keins ist, wird abgewiesen statt ignoriert.
    assert.equal((await call('POST', route, { body: { expected_count: recounted.count, expected_token: 42 } })).status, 400);
    assert.equal((await call('POST', route, { body: { expected_count: recounted.count, expected_token: '' } })).status, 400);
    assert.equal(who(arrived), null);

    // Mit der frischen Bestaetigung laeuft es - und fuellt mit der Person, die sie genannt hat.
    const fresh = (await call('GET', route)).body.data;
    const applied = await call('POST', route, { body: { expected_count: fresh.count, expected_token: fresh.token } });
    assert.equal(applied.status, 200);
    assert.equal(who(arrived), MARIA.id);
  } finally {
    db.prepare(`DELETE FROM calendar_events WHERE id IN (${ids.join(',')})`).run();
    db.prepare('DELETE FROM external_calendars WHERE id = ?').run(refId);
  }
});

// ────────────────────────────────────────────────────────────────────────────
// #1307: Ein Termin, der VOR #1306 zwischen zwei Kalendern desselben Kontos
// umgezogen ist, traegt noch die Standard-Person des ALTEN Kalenders - der
// Laufzeit-Fix sieht den Umzug nie wieder. Dieselbe Aktion listet ihn in der
// Vorschau, nach derselben "unangetastet"-Regel wie der Umzug, und stellt ihn
// nur um, wenn der Admin ihn einzeln abhakt: ein Kalender, dessen
// Standard-Person spaeter umgestellt wurde, sieht in den Daten genauso aus.
// Jeder Fall unter "bleibt" haengt an einer Klausel; faellt sie, steht genau
// dieser Fall in der Liste.
// ────────────────────────────────────────────────────────────────────────────

function seedMovedFixture() {
  const calendar = (source, externalId, assignee) => withCalendarDefault(db.prepare(`
    INSERT INTO external_calendars (source, external_id, name)
    VALUES (?, ?, 'Moved')
  `).run(source, externalId).lastInsertRowid, assignee);
  const account = (name) => Number(db.prepare(`
    INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES (?, ?, 'u', 'p')
  `).run(name, `https://dav.example/${name}/`).lastInsertRowid);
  const select = (accountId, url) => db.prepare(`
    INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, enabled)
    VALUES (?, ?, 'Moved', 1)
  `).run(accountId, url);

  // Eine Person, die kein Kalender als Standard fuehrt.
  const HAND = Number(db.prepare(`
    INSERT INTO users (username, display_name, password_hash, role) VALUES ('mv-hand', 'Hand', 'x', 'member')
  `).run().lastInsertRowid);
  const X = account('mv-x');
  const Y = account('mv-y');
  const urls = {
    a: 'https://dav.example/mv-x/anna/', b: 'https://dav.example/mv-x/ben/',
    none: 'https://dav.example/mv-x/none/', other: 'https://dav.example/mv-y/other/',
  };
  const cals = {
    a: calendar('caldav', urls.a, MARIA.id),
    b: calendar('caldav', urls.b, TOM.id),
    none: calendar('caldav', urls.none, null),
    // Ein ANDERES Konto: seine Standard-Person ist keine Spur eines Umzugs nach B.
    other: calendar('caldav', urls.other, ADMIN.id),
    gA: calendar('google', 'mv-google-a', MARIA.id),
    gB: calendar('google', 'mv-google-b', TOM.id),
    apA: calendar('apple', 'https://icloud.example/mv-a/', MARIA.id),
    apB: calendar('apple', 'https://icloud.example/mv-b/', TOM.id),
  };
  select(X, urls.a); select(X, urls.b); select(X, urls.none); select(Y, urls.other);

  const events = [];
  const event = (title, {
    refId, source = 'caldav', primary = null, rows = [], rrule = null, userModified = 0, targetCaldav = null,
    visibility = 'all', createdBy = ADMIN.id, start = '2036-02-04T10:00',
  } = {}) => {
    const id = Number(db.prepare(`
      INSERT INTO calendar_events
        (title, start_datetime, end_datetime, created_by, external_source, calendar_ref_id, assigned_to,
         recurrence_rule, user_modified, target_caldav_calendar_url, external_calendar_id, visibility)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(title, start, start, createdBy, source, refId, primary, rrule, userModified, targetCaldav, `${title}@remote`, visibility).lastInsertRowid);
    for (const uid of rows) db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(id, uid);
    events.push(id);
    return id;
  };

  const ids = {
    // Umgestellt werden: die einzige Zuweisung ist die Standard-Person eines
    // anderen Kalenders desselben Kontos, `assigned_to` leer oder dieselbe.
    moved:        event('mv-moved', { refId: cals.b, primary: MARIA.id, rows: [MARIA.id] }),
    movedRows:    event('mv-moved-rows', { refId: cals.b, rows: [MARIA.id] }),
    movedSeries:  event('mv-moved-series', { refId: cals.b, primary: MARIA.id, rows: [MARIA.id], rrule: 'FREQ=WEEKLY;COUNT=3' }),
    movedGoogle:  event('mv-moved-google', { refId: cals.gB, source: 'google', primary: MARIA.id, rows: [MARIA.id] }),
    movedApple:   event('mv-moved-apple', { refId: cals.apB, source: 'apple', primary: MARIA.id, rows: [MARIA.id] }),
    // Bleibt:
    // von Hand einer Person zugewiesen, die kein Kalender als Standard fuehrt
    manual:       event('mv-manual', { refId: cals.b, primary: HAND, rows: [HAND] }),
    // von Hand GENAU der Standard-Person von A zugewiesen: der Termin wurde in
    // Yuvomi bearbeitet (`user_modified`), und das kann kein Umzug gewesen sein
    manualSame:   event('mv-manual-same', { refId: cals.b, primary: MARIA.id, rows: [MARIA.id], userModified: 1 }),
    twoPeople:    event('mv-two', { refId: cals.b, primary: MARIA.id, rows: [MARIA.id, ADMIN.id] }),
    otherPrimary: event('mv-other-primary', { refId: cals.b, primary: ADMIN.id, rows: [MARIA.id] }),
    otherAccount: event('mv-other-account', { refId: cals.b, primary: ADMIN.id, rows: [ADMIN.id] }),
    noDefaultB:   event('mv-no-default', { refId: cals.none, primary: MARIA.id, rows: [MARIA.id] }),
    ownCalendar:  event('mv-own', { refId: cals.a, primary: MARIA.id, rows: [MARIA.id] }),
    crossSource:  event('mv-cross-source', { refId: cals.gB, source: 'google', primary: ADMIN.id, rows: [ADMIN.id] }),
    pushedOut:    event('mv-pushed', { refId: cals.b, primary: MARIA.id, rows: [MARIA.id], targetCaldav: urls.b }),
  };
  // Ein verknuepftes Vorkommen der Serie, das die Zuweisung NICHT selbst fuehrt:
  // es erbt sie vom Master und muss mit ihm umziehen.
  const override = Number(db.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, created_by, external_source, recurrence_parent_id, recurrence_id, overridden_fields)
    VALUES ('mv-moved-series-override', '2036-02-11T12:00', '2036-02-11T13:00', ?, 'local', ?, '2036-02-11', '["title","start_datetime","end_datetime"]')
  `).run(ADMIN.id, ids.movedSeries).lastInsertRowid);
  events.push(override);
  // Wie jede Ersetzung: das Vorkommen des Masters an diesem Tag faellt aus.
  db.prepare("INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, '2036-02-11')").run(ids.movedSeries);

  const cleanup = () => {
    db.prepare(`DELETE FROM reminders WHERE entity_type = 'event' AND entity_id IN (${events.join(',')})`).run();
    db.prepare(`DELETE FROM calendar_event_exceptions WHERE event_id IN (${events.join(',')})`).run();
    db.prepare(`DELETE FROM calendar_events WHERE id IN (${events.join(',')})`).run();
    db.prepare(`DELETE FROM external_calendars WHERE id IN (${Object.values(cals).join(',')})`).run();
    db.prepare('DELETE FROM caldav_calendar_selection WHERE account_id IN (?, ?)').run(X, Y);
    db.prepare('DELETE FROM caldav_accounts WHERE id IN (?, ?)').run(X, Y);
    db.prepare('DELETE FROM users WHERE id = ?').run(HAND);
  };
  return { cals, ids, event, cleanup, HAND };
}

const assignmentOf = (id) => ({
  assignedTo: db.prepare('SELECT assigned_to AS a FROM calendar_events WHERE id = ?').get(id).a,
  users: db.prepare('SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id').all(id).map((r) => r.user_id),
});

const MOVED_KEYS = ['moved', 'movedRows', 'movedSeries', 'movedGoogle', 'movedApple'];
const pick = (entry) => ({ event_id: entry.event_id, from_user_id: entry.from_user_id, to_user_id: entry.to_user_id });

test('default-assignee-backfill - die Vorschau listet vor #1306 umgezogene Termine einzeln (#1307)', async () => {
  const route = '/external-calendars/default-assignee-backfill';
  const before = (await call('GET', route)).body.data;
  const { ids, cleanup } = seedMovedFixture();
  try {
    const counted = (await call('GET', route)).body.data;
    // Die Zahl und das Token bleiben die des Nachtragens (#1154, #1171): ein
    // umgezogener Termin ist kein Teil der pauschalen Menge.
    assert.equal(counted.count, before.count, 'die Zahl nennt nur leere Termine');
    assert.equal(counted.token, before.token, 'das Token auch');

    const listed = counted.moved.filter((m) => Object.values(ids).includes(m.event_id));
    assert.deepEqual(listed.map((m) => m.event_id).sort((a, b) => a - b),
      MOVED_KEYS.map((k) => ids[k]).sort((a, b) => a - b), 'genau die fuenf umgezogenen Termine, jeder einzeln');
    const first = listed.find((m) => m.event_id === ids.moved);
    assert.deepEqual(first, {
      event_id: ids.moved, title: 'mv-moved', start_datetime: '2036-02-04T10:00', all_day: 0,
      calendar_name: 'Moved', from_user_id: MARIA.id, from_name: 'Maria', to_user_id: TOM.id, to_name: 'Tom',
      // Die Mengen (#1897), mit einer Person je Kalender je ein Eintrag.
      from_user_ids: [MARIA.id], from_names: ['Maria'], to_user_ids: [TOM.id], to_names: ['Tom'],
    }, 'Titel, Datum, Kalender und "X -> Y" fuer die Vorschau');
  } finally {
    cleanup();
  }
});

test('default-assignee-backfill - ohne Auswahl bleibt jeder umgezogene Termin stehen (#1307)', async () => {
  const route = '/external-calendars/default-assignee-backfill';
  const { ids, cleanup } = seedMovedFixture();
  try {
    // Ein Termin in einem Kalender, dessen Standard-Person spaeter umgestellt
    // wurde, sieht genau so aus wie ein umgezogener. Eine Bestaetigung, die
    // nichts einzeln abhakt - ein API-Client von vor der Liste -, darf ihn
    // deshalb nicht umstellen.
    const counted = (await call('GET', route)).body.data;
    const applied = await call('POST', route, { body: { expected_count: counted.count, expected_token: counted.token } });
    assert.equal(applied.status, 200);
    for (const key of MOVED_KEYS) {
      assert.deepEqual(assignmentOf(ids[key]), key === 'movedRows'
        ? { assignedTo: null, users: [MARIA.id] }
        : { assignedTo: MARIA.id, users: [MARIA.id] }, `${key}: nicht abgehakt, nicht umgestellt`);
    }
  } finally {
    cleanup();
  }
});

test('default-assignee-backfill - stellt nur die abgehakten Termine um (#1307)', async () => {
  const route = '/external-calendars/default-assignee-backfill';
  const { ids, cleanup, HAND } = seedMovedFixture();
  try {
    const counted = (await call('GET', route)).body.data;
    const byId = new Map(counted.moved.map((m) => [m.event_id, m]));
    const chosen = ['moved', 'movedRows', 'movedSeries', 'movedGoogle'];
    const moves = chosen.map((k) => pick(byId.get(ids[k])));

    const applied = await call('POST', route, { body: { expected_count: counted.count, expected_token: counted.token, moves } });
    assert.equal(applied.status, 200);
    assert.equal(applied.body.data.assigned, counted.count + chosen.length);

    for (const key of chosen) {
      assert.deepEqual(assignmentOf(ids[key]), { assignedTo: TOM.id, users: [TOM.id] }, `${key}: abgehakt, die Person des Kalenders, in dem er liegt`);
    }
    assert.deepEqual(assignmentOf(ids.movedApple), { assignedTo: MARIA.id, users: [MARIA.id] }, 'abgewaehlt: bleibt');
    assert.deepEqual(assignmentOf(ids.manual), { assignedTo: HAND, users: [HAND] }, 'von Hand zugewiesen bleibt');
    assert.deepEqual(assignmentOf(ids.manualSame), { assignedTo: MARIA.id, users: [MARIA.id] }, 'von Hand auf die Person von A: bleibt');
    assert.deepEqual(assignmentOf(ids.twoPeople), { assignedTo: MARIA.id, users: [ADMIN.id, MARIA.id].sort((a, b) => a - b) }, 'zwei Personen bleiben');
    assert.deepEqual(assignmentOf(ids.otherPrimary), { assignedTo: ADMIN.id, users: [MARIA.id] }, 'andere primaere Person bleibt');
    assert.deepEqual(assignmentOf(ids.otherAccount), { assignedTo: ADMIN.id, users: [ADMIN.id] }, 'Standard-Person eines ANDEREN Kontos bleibt');
    assert.deepEqual(assignmentOf(ids.noDefaultB), { assignedTo: MARIA.id, users: [MARIA.id] }, 'ein Kalender ohne Standard-Person nimmt nichts weg');
    assert.deepEqual(assignmentOf(ids.ownCalendar), { assignedTo: MARIA.id, users: [MARIA.id] }, 'im eigenen Kalender nichts zu tun');
    assert.deepEqual(assignmentOf(ids.crossSource), { assignedTo: ADMIN.id, users: [ADMIN.id] }, 'ein anderer Anbieter ist kein Umzug');
    assert.deepEqual(assignmentOf(ids.pushedOut), { assignedTo: MARIA.id, users: [MARIA.id] }, 'hinausgepusht: Handarbeit');

    // Die Serie: jedes Vorkommen, auch das verknuepfte, traegt jetzt Tom.
    const listed = await call('GET', '/?from=2036-02-01&to=2036-02-28');
    const series = listed.body.data.filter((e) => String(e.title).startsWith('mv-moved-series'));
    assert.deepEqual(series.map((e) => e.title).sort(),
      ['mv-moved-series', 'mv-moved-series', 'mv-moved-series-override'], 'drei Vorkommen, eins davon ersetzt');
    for (const occ of series) assert.equal(occ.assigned_to, TOM.id, `${occ.title} ${occ.start_datetime}`);

    const again = (await call('GET', route)).body.data;
    assert.deepEqual(again.moved.filter((m) => Object.values(ids).includes(m.event_id)).map((m) => m.event_id), [ids.movedApple],
      'nur der abgewaehlte steht noch in der Liste');
  } finally {
    cleanup();
  }
});

test('default-assignee-backfill - die Vorschau folgt der Kalender-Sichtbarkeit, auch fuer den Admin (#1307)', async () => {
  const route = '/external-calendars/default-assignee-backfill';
  const { cals, event, cleanup } = seedMovedFixture();
  try {
    // Kandidaten nach der Regel, aber nicht fuer den Admin sichtbar: privat von
    // Maria, und "nur Zugewiesene" von Maria, dem Admin nicht zugewiesen.
    const hidden = [
      event('mv-private-maria', { refId: cals.b, primary: MARIA.id, rows: [MARIA.id], visibility: 'private', createdBy: MARIA.id }),
      event('mv-assignees-maria', { refId: cals.b, primary: MARIA.id, rows: [MARIA.id], visibility: 'assignees', createdBy: MARIA.id }),
    ];
    // Gegenstueck: privat, aber vom Admin selbst angelegt - fuer ihn sichtbar.
    const own = event('mv-private-admin', { refId: cals.b, primary: MARIA.id, rows: [MARIA.id], visibility: 'private', createdBy: ADMIN.id });

    const counted = (await call('GET', route)).body.data;
    const listed = counted.moved.map((m) => m.event_id);
    for (const id of hidden) assert.ok(!listed.includes(id), `nicht sichtbarer Termin ${id} steht nicht in der Vorschau`);
    assert.ok(listed.includes(own), 'der eigene private Termin steht darin');
    assert.equal(counted.moved_total, listed.length, 'gezaehlt wird nur, was sichtbar ist');
    assert.ok(!JSON.stringify(counted).includes('mv-private-maria'), 'kein Titel eines fremden privaten Termins');

    // Und umstellen laesst er sich auch nicht.
    const refused = await call('POST', route, { body: {
      expected_count: counted.count, expected_token: counted.token,
      moves: [{ event_id: hidden[0], from_user_id: MARIA.id, to_user_id: TOM.id }],
    } });
    assert.equal(refused.status, 409);
    assert.deepEqual(assignmentOf(hidden[0]), { assignedTo: MARIA.id, users: [MARIA.id] });
  } finally {
    cleanup();
  }
});

test('default-assignee-backfill - die Bestaetigung prueft jeden Umzug einzeln, ohne die ganze Liste zu laden (#1307)', async () => {
  const route = '/external-calendars/default-assignee-backfill';
  const { ids, cleanup } = seedMovedFixture();
  const original = db.prepare;
  const materialized = [];
  try {
    const counted = (await call('GET', route)).body.data;
    const entry = counted.moved.find((m) => m.event_id === ids.moved);
    // Jede Abfrage der Umzugsregel, die waehrend des POST ALLE Zeilen holt, wird notiert.
    db.prepare = function prepareSpy(sql) {
      const stmt = original.call(this, sql);
      if (!String(sql).includes('JOIN event_assignments cur')) return stmt;
      const all = stmt.all.bind(stmt);
      stmt.all = (...args) => { const rows = all(...args); materialized.push(rows.length); return rows; };
      return stmt;
    };
    const applied = await call('POST', route, { body: {
      expected_count: counted.count, expected_token: counted.token, moves: [pick(entry)],
    } });
    db.prepare = original;
    assert.equal(applied.status, 200);
    assert.deepEqual(materialized, [], 'keine Kandidatenliste geladen, nur Punktabfragen');
    assert.deepEqual(assignmentOf(ids.moved), { assignedTo: TOM.id, users: [TOM.id] });
  } finally {
    db.prepare = original;
    cleanup();
  }
});

test('default-assignee-backfill - hinter der Obergrenze wird weitergeblaettert (#1307)', async () => {
  const route = '/external-calendars/default-assignee-backfill';
  const { movedCandidatesLimit } = await import('../server/services/sync-assignment.js');
  const { ids, cleanup } = seedMovedFixture();
  const saved = movedCandidatesLimit.max;
  const fixture = new Set(Object.values(ids));
  try {
    movedCandidatesLimit.max = 3;
    const seen = [];
    let page = (await call('GET', route)).body.data;
    const total = page.moved_total;
    assert.equal(page.moved_offset, 0);
    // Nichts abhaken, nur blaettern: jeder Kandidat muss erreichbar sein.
    for (let guard = 0; guard < 10; guard += 1) {
      seen.push(...page.moved.map((m) => m.event_id));
      if (!page.moved_next) break;
      const next = await call('GET', `${route}?moved_after=${encodeURIComponent(page.moved_next)}`);
      assert.equal(next.status, 200);
      assert.equal(next.body.data.moved_offset, seen.length, 'die Seite weiss, wo sie steht');
      page = next.body.data;
    }
    assert.equal(seen.length, total, 'jede Seite traegt neue Termine, bis alle gesehen sind');
    assert.equal(new Set(seen).size, seen.length, 'keiner doppelt');
    for (const key of ['moved', 'movedRows', 'movedSeries', 'movedGoogle', 'movedApple']) {
      assert.ok(seen.includes(ids[key]), `${key} ist erreichbar`);
    }
    assert.ok([...fixture].some((id) => seen.includes(id)));
    assert.equal((await call('GET', `${route}?moved_after=kaputt`)).status, 400);
  } finally {
    movedCandidatesLimit.max = saved;
    cleanup();
  }
});

test('default-assignee-backfill - Vorschau und Bestaetigung haben dieselbe Obergrenze (#1307)', async () => {
  const route = '/external-calendars/default-assignee-backfill';
  const { movedCandidatesLimit } = await import('../server/services/sync-assignment.js');
  assert.equal(movedCandidatesLimit?.max, 5000, 'die Grenze der Vorschau ist die der Bestaetigung');
  const { ids, cleanup } = seedMovedFixture();
  const saved = movedCandidatesLimit.max;
  const fixture = new Set(Object.values(ids));
  try {
    // Die Route liest die Grenze bei jedem Aufruf aus demselben Objekt; der Test
    // setzt sie klein, statt 5001 Termine anzulegen.
    movedCandidatesLimit.max = 3;
    const counted = (await call('GET', route)).body.data;
    const total = counted.moved_total;
    assert.ok(total >= 5, `alle fuenf umgezogenen Termine zaehlen mit (${total})`);
    assert.equal(counted.moved.length, 3, 'die Vorschau liefert hoechstens die Grenze');
    const order = counted.moved.map((m) => `${m.start_datetime}#${String(m.event_id).padStart(9, '0')}`);
    assert.deepEqual(order, [...order].sort(), 'stabil sortiert, aelteste zuerst');

    // Die Standard-Bestaetigung - alles vorausgewaehlt - geht durch.
    const moves = counted.moved.map(pick);
    const applied = await call('POST', route, { body: { expected_count: counted.count, expected_token: counted.token, moves } });
    assert.equal(applied.status, 200, JSON.stringify(applied.body));

    const again = (await call('GET', route)).body.data;
    assert.equal(again.moved_total, total - 3, 'die uebrigen erscheinen beim naechsten Oeffnen');
    assert.ok(again.moved.every((m) => !moves.some((x) => x.event_id === m.event_id)));
    assert.ok(again.moved.some((m) => fixture.has(m.event_id)));

    // Mehr als die Grenze bleibt ein 400 - mit einer Meldung, die sie nennt.
    const tooMany = [1, 2, 3, 4].map((n) => ({ event_id: 900000 + n, from_user_id: MARIA.id, to_user_id: TOM.id }));
    const refused = await call('POST', route, { body: { expected_count: again.count, expected_token: again.token, moves: tooMany } });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /\b3\b/, 'die Meldung nennt die Grenze');
  } finally {
    movedCandidatesLimit.max = saved;
    cleanup();
  }
});

test('default-assignee-backfill - die Bestaetigung prueft die Umzuege in Happen mit EINER vorbereiteten Abfrage (#1440)', async () => {
  // Eine volle Seite sind 5000 Umzuege. Je Eintrag eine frisch vorbereitete
  // Abfrage, alle ohne Pause, blockierte den Server fuer die ganze Pruefung.
  const route = '/external-calendars/default-assignee-backfill';
  const { backfillBatch } = await import('../server/services/sync-assignment.js');
  const { ids, cleanup } = seedMovedFixture();
  const original = db.prepare;
  const saved = backfillBatch.size;
  let prepared = 0;
  const log = [];
  try {
    const counted = (await call('GET', route)).body.data;
    const moves = counted.moved.filter((m) => MOVED_KEYS.some((k) => ids[k] === m.event_id)).map(pick);
    assert.equal(moves.length, 5, 'Vorbedingung: fuenf abgehakte Umzuege');
    backfillBatch.size = 2;
    // Jede Punktabfrage der Umzugsregel wird gezaehlt, jede Ausfuehrung notiert.
    // Beim ersten Aufruf reiht sich ein Rivale ein: steht er vor dem dritten
    // Aufruf im Protokoll, hat die Pruefung nach dem ersten Happen Luft gegeben.
    db.prepare = function prepareSpy(sql) {
      const stmt = original.call(this, sql);
      if (!String(sql).includes('eca.id <> ec.id') || !String(sql).includes('e.id = @eventId')) return stmt;
      prepared += 1;
      const get = stmt.get.bind(stmt);
      stmt.get = (...args) => {
        if (!log.length) setImmediate(() => log.push('rivale'));
        log.push('get');
        return get(...args);
      };
      return stmt;
    };
    const applied = await call('POST', route, { body: {
      expected_count: counted.count, expected_token: counted.token, moves,
    } });
    db.prepare = original;
    assert.equal(applied.status, 200, JSON.stringify(applied.body));
    assert.equal(applied.body.data.assigned, counted.count + moves.length);
    assert.equal(prepared, 2, 'je eine vorbereitete Abfrage fuer Pruefung und Schreiben, nicht eine je Eintrag');
    assert.equal(log.indexOf('rivale'), 2, `Luft nach dem ersten Happen der Pruefung: ${log.join(' ')}`);
  } finally {
    db.prepare = original;
    backfillBatch.size = saved;
    cleanup();
  }
});

test('default-assignee-backfill - ein veralteter Umzug im letzten Happen: 409, nichts geschrieben (#1440)', async () => {
  const route = '/external-calendars/default-assignee-backfill';
  const { backfillBatch } = await import('../server/services/sync-assignment.js');
  const { ids, cleanup, HAND } = seedMovedFixture();
  const saved = backfillBatch.size;
  try {
    const counted = (await call('GET', route)).body.data;
    const moves = MOVED_KEYS.map((k) => pick(counted.moved.find((m) => m.event_id === ids[k])));
    // Der letzte abgehakte Termin ist inzwischen von Hand zugewiesen.
    db.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ?').run(HAND, ids.movedApple);
    db.prepare('UPDATE event_assignments SET user_id = ? WHERE event_id = ?').run(HAND, ids.movedApple);
    backfillBatch.size = 2;
    const refused = await call('POST', route, { body: {
      expected_count: counted.count, expected_token: counted.token, moves,
    } });
    assert.equal(refused.status, 409);
    for (const key of ['moved', 'movedSeries', 'movedGoogle']) {
      assert.deepEqual(assignmentOf(ids[key]), { assignedTo: MARIA.id, users: [MARIA.id] }, `${key}: nichts geschrieben`);
    }
    assert.deepEqual(assignmentOf(ids.movedRows), { assignedTo: null, users: [MARIA.id] });
  } finally {
    backfillBatch.size = saved;
    cleanup();
  }
});

test('default-assignee-backfill - die Bestaetigung bindet jeden abgehakten Termin (#1307, #1171)', async () => {
  const route = '/external-calendars/default-assignee-backfill';
  const { ids, cleanup } = seedMovedFixture();
  try {
    const counted = (await call('GET', route)).body.data;
    const entry = counted.moved.find((m) => m.event_id === ids.moved);
    const body = (moves) => ({ body: { expected_count: counted.count, expected_token: counted.token, moves } });

    // Keine Liste, kein Termin: abgewiesen statt ignoriert.
    for (const bad of ['x', [1], [{ event_id: ids.moved }], [{ ...pick(entry), event_id: 'a' }], [pick(entry), pick(entry)]]) {
      assert.equal((await call('POST', route, body(bad))).status, 400, JSON.stringify(bad));
    }

    // Abgehakt war Maria -> Tom. Wer inzwischen etwas anderes waere, ist nicht bestaetigt.
    const stale = await call('POST', route, body([{ ...pick(entry), from_user_id: ADMIN.id }]));
    assert.equal(stale.status, 409);
    assert.ok(Array.isArray(stale.body.data.moved), 'die 409 bringt die aktuelle Liste mit');
    const wrongTarget = await call('POST', route, body([{ ...pick(entry), to_user_id: ADMIN.id }]));
    assert.equal(wrongTarget.status, 409);
    // Ein Termin, der gar nicht zur Wahl stand.
    const notOffered = await call('POST', route, body([{ event_id: ids.manual, from_user_id: MARIA.id, to_user_id: TOM.id }]));
    assert.equal(notOffered.status, 409);
    assert.deepEqual(assignmentOf(ids.moved), { assignedTo: MARIA.id, users: [MARIA.id] }, 'eine veraltete Auswahl stellt nichts um');

    // Zwischen Bestaetigung und Abarbeitung von Hand bearbeitet: bleibt stehen.
    const { applyDefaultAssigneesToExisting } = await import('../server/services/sync-assignment.js');
    db.prepare('UPDATE calendar_events SET user_modified = 1 WHERE id = ?').run(ids.moved);
    const written = await applyDefaultAssigneesToExisting(db, [{ eventId: ids.moved, userIds: [TOM.id], fromUserIds: [MARIA.id] }]);
    assert.equal(written, 0);
    assert.deepEqual(assignmentOf(ids.moved), { assignedTo: MARIA.id, users: [MARIA.id] }, 'die Hand gewinnt auch mitten im Lauf');
  } finally {
    cleanup();
  }
});

test('default-assignee-backfill - oeffnet kein privates Anhang-Dokument und macht keins family (#1358)', async () => {
  const { applyDefaultAssigneesToExisting, listBackfillCandidates } = await import('../server/services/sync-assignment.js');
  const refId = withCalendarDefault(db.prepare(`
    INSERT INTO external_calendars (source, external_id, name)
    VALUES ('caldav', 'https://dav.example/backfill-private/', 'Privat')
  `).run().lastInsertRowid, TOM.id);
  const doc = (visibility) => db.prepare(`
    INSERT INTO family_documents (name, original_name, mime_type, file_size, content_data, visibility, created_by)
    VALUES ('bf-privat', 'bf-privat.txt', 'text/plain', 1, 'x', ?, ?)
  `).run(visibility, ADMIN.id).lastInsertRowid;
  const privateDoc = doc('private');
  const restrictedDoc = doc('restricted');
  const mk = (title, documentId) => db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, created_by, external_source, calendar_ref_id, visibility, attachment_document_id)
    VALUES (?, '2035-06-01T10:00', ?, 'caldav', ?, 'all', ?)
  `).run(title, ADMIN.id, refId, documentId).lastInsertRowid;
  const ids = [mk('bf-private-doc', privateDoc), mk('bf-restricted-doc', restrictedDoc)];
  const state = (id) => ({
    visibility: db.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(id).visibility,
    access: db.prepare('SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id').all(id).map((r) => r.user_id),
  });
  try {
    const snapshot = listBackfillCandidates(db).filter((c) => ids.includes(c.eventId));
    assert.equal(snapshot.length, 2);
    assert.equal(await applyDefaultAssigneesToExisting(db, snapshot), 2);
    assert.deepEqual(state(privateDoc), { visibility: 'private', access: [] }, 'privat bleibt privat, auch am Termin fuer alle');
    assert.deepEqual(state(restrictedDoc), { visibility: 'restricted', access: [] },
      'am Termin fuer alle bleibt die Einschraenkung der Besitzerin: niemand kommt dazu, family wird es nicht');
  } finally {
    db.prepare(`DELETE FROM calendar_events WHERE id IN (${ids.join(',')})`).run();
    db.prepare('DELETE FROM external_calendars WHERE id = ?').run(refId);
  }
});

test('default-assignee-backfill - arbeitet in Happen und kommt trotzdem bis zum Ende (#1154)', async () => {
  const { applyDefaultAssigneesToExisting } = await import('../server/services/sync-assignment.js');
  const refId = withCalendarDefault(db.prepare(`
    INSERT INTO external_calendars (source, external_id, name)
    VALUES ('caldav', 'https://dav.example/backfill-batch/', 'Batch')
  `).run().lastInsertRowid, TOM.id);
  const ids = [1, 2, 3].map((n) => db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, created_by, external_source, calendar_ref_id)
    VALUES (?, '2035-04-01T10:00', ?, 'caldav', ?)
  `).run(`bf-batch-${n}`, ADMIN.id, refId).lastInsertRowid);
  try {
    // Andere Tests der Datei koennen Kandidaten hinterlassen: gemessen wird, dass alle drei gefuellt sind.
    const assigned = await applyDefaultAssigneesToExisting(db, undefined, { batchSize: 1 });
    assert.ok(assigned >= 3, `mindestens drei Happen, bekommen ${assigned}`);
    for (const id of ids) {
      assert.equal(db.prepare('SELECT assigned_to AS a FROM calendar_events WHERE id = ?').get(id).a, TOM.id);
    }
  } finally {
    db.prepare(`DELETE FROM calendar_events WHERE id IN (${ids.join(',')})`).run();
    db.prepare('DELETE FROM external_calendars WHERE id = ?').run(refId);
  }
});

test('default-assignee-backfill - arbeitet nur die bestätigte Liste ab und prüft jede Zeile erneut (#1154)', async () => {
  const { applyDefaultAssigneesToExisting, listBackfillCandidates } = await import('../server/services/sync-assignment.js');
  const refId = withCalendarDefault(db.prepare(`
    INSERT INTO external_calendars (source, external_id, name)
    VALUES ('caldav', 'https://dav.example/backfill-snapshot/', 'Snapshot')
  `).run().lastInsertRowid, TOM.id);
  const mk = (title) => db.prepare(`
    INSERT INTO calendar_events (title, start_datetime, created_by, external_source, calendar_ref_id)
    VALUES (?, '2035-05-01T10:00', ?, 'caldav', ?)
  `).run(title, ADMIN.id, refId).lastInsertRowid;
  const kept = mk('bf-snap-kept');
  const handAssigned = mk('bf-snap-hand');
  const ids = [kept, handAssigned];
  try {
    const snapshot = listBackfillCandidates(db).filter((c) => ids.includes(c.eventId));
    assert.equal(snapshot.length, 2);

    // Zwischen Bestätigung und Abarbeitung: eine Zuweisung von Hand und ein neuer Kandidat.
    db.prepare('UPDATE calendar_events SET assigned_to = ? WHERE id = ?').run(MARIA.id, handAssigned);
    db.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(handAssigned, MARIA.id);
    const arrived = mk('bf-snap-arrived');
    ids.push(arrived);

    const assigned = await applyDefaultAssigneesToExisting(db, snapshot, { batchSize: 1 });
    assert.equal(assigned, 1, 'nur der unveraenderte Kandidat zaehlt');
    const who = (id) => db.prepare('SELECT assigned_to AS a FROM calendar_events WHERE id = ?').get(id).a;
    assert.equal(who(kept), TOM.id);
    assert.equal(who(handAssigned), MARIA.id, 'die Hand gewinnt auch mitten im Lauf');
    assert.equal(who(arrived), null, 'ein nachtraeglich hinzugekommener Kandidat war nicht bestaetigt');
  } finally {
    db.prepare(`DELETE FROM calendar_events WHERE id IN (${ids.join(',')})`).run();
    db.prepare('DELETE FROM external_calendars WHERE id = ?').run(refId);
  }
});

test('PUT /google/readonly — 400 non-boolean + Happy', async () => {
  assert.equal((await call('PUT', '/google/readonly', { body: { readonly: 'yes' } })).status, 400);
  const ok = await call('PUT', '/google/readonly', { body: { readonly: true } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.readonly, true);
});

test('DELETE /google/disconnect + DELETE /apple/disconnect', async () => {
  assert.equal((await call('DELETE', '/google/disconnect')).status, 200);
  assert.equal((await call('DELETE', '/apple/disconnect')).status, 204);
});

test('GET /caldav/accounts — leere Liste', async () => {
  const res = await call('GET', '/caldav/accounts');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data, []);
});

test('POST /apple/connect — Validierungs-400s (vor Netz)', async () => {
  assert.equal((await call('POST', '/apple/connect', { body: { url: 'ftp://x', username: 'u', password: 'p' } })).status, 400);
  assert.equal((await call('POST', '/apple/connect', { body: { url: 'https://x', username: '', password: 'p' } })).status, 400);
  assert.equal((await call('POST', '/apple/connect', { body: { url: 'https://x', username: 'u', password: '' } })).status, 400);
});

test('PATCH /google/calendars — Validierungs-400s (vor Netz)', async () => {
  assert.equal((await call('PATCH', '/google/calendars', { body: { enabled: true } })).status, 400);
  assert.equal((await call('PATCH', '/google/calendars', { body: { calendarId: 'c', enabled: 'yes' } })).status, 400);
});

test('POST /caldav/accounts + PATCH-Routen — 400 bei fehlenden Feldern', async () => {
  assert.equal((await call('POST', '/caldav/accounts', { body: { name: 'x' } })).status, 400);
  assert.equal((await call('PATCH', '/caldav/accounts/1/calendars', { body: { calendarUrl: 'u' } })).status, 400);
  assert.equal((await call('PATCH', '/caldav/accounts/1/reminder-lists', { body: { listUrl: 'u' } })).status, 400);
});

// ════════════════════════════════════════════════════════════════════════════════
// ICS-Subscriptions
// ════════════════════════════════════════════════════════════════════════════════

test('GET /subscriptions — Liste (leer, dann mit Eintrag)', async () => {
  const empty = await call('GET', '/subscriptions', { actor: ADMIN });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.data, []);
  db.prepare("INSERT INTO ics_subscriptions (name, url, color, created_by, shared) VALUES ('Feed','https://x.test/f.ics','#FF0000',1,1)").run();
  const withOne = await call('GET', '/subscriptions', { actor: ADMIN });
  assert.equal(withOne.body.data.length, 1);
  assert.equal(withOne.body.data[0].name, 'Feed');
});

test('POST /subscriptions — Validierungs-400s (name/url/protokoll/color)', async () => {
  assert.equal((await call('POST', '/subscriptions', { body: { name: '', url: 'https://x/f.ics', color: '#FF0000' } })).status, 400);
  assert.equal((await call('POST', '/subscriptions', { body: { name: 'F', color: '#FF0000' } })).status, 400);
  const badProto = await call('POST', '/subscriptions', { body: { name: 'F', url: 'http://x/f.ics', color: '#FF0000' } });
  assert.equal(badProto.status, 400, 'http:// ohne Private-Network-Opt-in abgelehnt');
  assert.equal((await call('POST', '/subscriptions', { body: { name: 'F', url: 'https://x/f.ics', color: 'red' } })).status, 400);
});

test('POST /subscriptions — prüft die Standard-Zuweisung schon beim Anlegen (#730)', async () => {
  // Das Anlegen synchronisiert unmittelbar; wer die Zuweisung erst danach im
  // Bearbeiten-Dialog setzen kann, verpasst die erste - oft größte - Ladung.
  // Netzfrei prüfbar ist die Annahme des Feldes: Beide Fälle scheitern an der
  // Validierung, bevor irgendein Abruf beginnt.
  const badType = await call('POST', '/subscriptions', {
    body: { name: 'F', url: 'https://x/f.ics', color: '#FF0000', default_assignee_user_id: 'abc' },
  });
  assert.equal(badType.status, 400);
  const unknownUser = await call('POST', '/subscriptions', {
    body: { name: 'F', url: 'https://x/f.ics', color: '#FF0000', default_assignee_user_id: 999999 },
  });
  assert.equal(unknownUser.status, 400, 'eine unbekannte Nutzer-ID darf nicht bis zum Anlegen durchrutschen');
});

test('PATCH /subscriptions/:id — 400/404/403/Happy', async () => {
  const subId = db.prepare("INSERT INTO ics_subscriptions (name, url, color, created_by, shared) VALUES ('Owned','https://x/o.ics','#00FF00',2,0)").run().lastInsertRowid;
  assert.equal((await call('PATCH', '/subscriptions/abc')).status, 400);
  assert.equal((await call('PATCH', `/subscriptions/999999`, { body: { name: 'X' } })).status, 404);
  assert.equal((await call('PATCH', `/subscriptions/${subId}`, { body: { name: '' } })).status, 400);
  assert.equal((await call('PATCH', `/subscriptions/${subId}`, { body: { color: 'nope' } })).status, 400);
  // Maria (Owner, non-admin) darf eigenen Sub ändern
  const ok = await call('PATCH', `/subscriptions/${subId}`, { actor: MARIA, body: { name: 'Renamed', shared: true } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.name, 'Renamed');
  // Tom (non-admin, fremd) -> 403
  const forbidden = await call('PATCH', `/subscriptions/${subId}`, { actor: TOM, body: { name: 'Hijack' } });
  assert.equal(forbidden.status, 403);
});

test('DELETE /subscriptions/:id — 400/404/403/204', async () => {
  const subId = db.prepare("INSERT INTO ics_subscriptions (name, url, color, created_by, shared) VALUES ('ToDelete','https://x/d.ics','#0000FF',2,1)").run().lastInsertRowid;
  assert.equal((await call('DELETE', '/subscriptions/abc')).status, 400);
  assert.equal((await call('DELETE', '/subscriptions/999999')).status, 404);
  assert.equal((await call('DELETE', `/subscriptions/${subId}`, { actor: TOM })).status, 403, 'ein geteiltes kennt er; ein privates waere 404 (test:household-visibility)');
  assert.equal((await call('DELETE', `/subscriptions/${subId}`, { actor: MARIA })).status, 204);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ics_subscriptions WHERE id=?').get(subId).n, 0);
});

test('DELETE /subscriptions/:id - Mitglieds-Token neben einer Admin-Sitzung 403, die Admin-Sitzung allein 204', async () => {
  const subId = db.prepare("INSERT INTO ics_subscriptions (name, url, color, created_by, shared) VALUES ('TokenProbe','https://x/t.ics','#0000FF',2,1)").run().lastInsertRowid;
  const withToken = await call('DELETE', `/subscriptions/${subId}`, {
    actor: { ...TOM, cookieSession: { userId: ADMIN.id, role: 'admin' } },
  });
  assert.equal(withToken.status, 403, 'isAdminRequest urteilt nach der Rolle des Token-Subjekts');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ics_subscriptions WHERE id=?').get(subId).n, 1);
  assert.equal((await call('DELETE', `/subscriptions/${subId}`, { actor: ADMIN })).status, 204);
});

// ════════════════════════════════════════════════════════════════════════════════
// POST /import (ICS-String, netz-frei)
// ════════════════════════════════════════════════════════════════════════════════

const SAMPLE_ICS = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:import-1@test',
  'SUMMARY:Importierter Termin', 'DTSTART:20350701T090000Z', 'DTEND:20350701T100000Z',
  'END:VEVENT', 'END:VCALENDAR',
].join('\r\n');

test('POST /import — 401 ohne authentifizierten Nutzer', async () => {
  const res = await call('POST', '/import', { actor: ANON, body: { ics: SAMPLE_ICS } });
  assert.equal(res.status, 401);
});

test('POST /import — 400 ohne ics und url', async () => {
  assert.equal((await call('POST', '/import', { actor: ADMIN, body: {} })).status, 400);
});

test('POST /import — 400 bei ungültiger Farbe', async () => {
  const res = await call('POST', '/import', { actor: ADMIN, body: { ics: SAMPLE_ICS, color: 'notacolor' } });
  assert.equal(res.status, 400);
});

test('POST /import — importiert ICS-String als echte lokale Termine', async () => {
  const res = await call('POST', '/import', { actor: ADMIN, body: { ics: SAMPLE_ICS, color: '#123456' } });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.imported, 1);
  const row = db.prepare("SELECT external_source, color FROM calendar_events WHERE title='Importierter Termin'").get();
  assert.equal(row.external_source, 'local', 'Import erzeugt bearbeitbare lokale Termine');
  assert.equal(row.color, '#123456');
});

// ════════════════════════════════════════════════════════════════════════════════
// Feed (ICS-Export)
// ════════════════════════════════════════════════════════════════════════════════

test('feed — Lebenszyklus getFeed/regenerate/setShowAssignees/clear', async () => {
  const none = await call('GET', '/feed', { actor: MARIA });
  assert.equal(none.status, 200);
  assert.equal(none.body.data, null, 'ohne Token null');

  const gen = await call('POST', '/feed/regenerate', { actor: MARIA });
  assert.equal(gen.status, 200);
  assert.ok(gen.body.data.token && gen.body.data.url.includes(`${gen.body.data.token}.ics`));

  const withToken = await call('GET', '/feed', { actor: MARIA });
  assert.equal(withToken.body.data.token, gen.body.data.token);

  assert.equal((await call('PUT', '/feed', { actor: MARIA, body: { showAssignees: 'nope' } })).status, 400);
  const put = await call('PUT', '/feed', { actor: MARIA, body: { showAssignees: true } });
  assert.equal(put.body.data.showAssignees, true);

  const del = await call('DELETE', '/feed', { actor: MARIA });
  assert.equal(del.body.data.token, null);
  assert.equal((await call('GET', '/feed', { actor: MARIA })).body.data, null);
});

// ════════════════════════════════════════════════════════════════════════════════
// Holidays
// ════════════════════════════════════════════════════════════════════════════════

test('GET /holidays — 400 bei fehlenden/ungültigen Params, [] im Bereich', async () => {
  assert.equal((await call('GET', '/holidays', { actor: MARIA })).status, 400);
  assert.equal((await call('GET', '/holidays?from=2030-01-01&to=badformat', { actor: MARIA })).status, 400);
  const ok = await call('GET', '/holidays?from=2030-01-01&to=2030-01-31', { actor: MARIA });
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray(ok.body.data));
});

// ════════════════════════════════════════════════════════════════════════════════
// GET /:id
// ════════════════════════════════════════════════════════════════════════════════

test('GET /:id — 404 für unbekannten Termin', async () => {
  assert.equal((await call('GET', '/9999999', { actor: ADMIN })).status, 404);
});

test('GET /:id — liefert Termin + serialisiert', async () => {
  const id = insertEvent({ title: 'SINGLE-GET', start_datetime: '2036-01-01T09:00' });
  const res = await call('GET', `/${id}`, { actor: ADMIN });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.title, 'SINGLE-GET');
  assert.ok(Array.isArray(res.body.data.assigned_users));
});

test('GET /:id — privat: fremd 404, auch Admin (kein Bypass)', async () => {
  const id = insertEvent({ title: 'PRIV-SINGLE', start_datetime: '2036-01-02T09:00', created_by: TOM.id, visibility: 'private' });
  assert.equal((await call('GET', `/${id}`, { actor: MARIA })).status, 404);
  assert.equal((await call('GET', `/${id}`, { actor: ADMIN })).status, 404);
  assert.equal((await call('GET', `/${id}`, { actor: TOM })).status, 200);
});

// ════════════════════════════════════════════════════════════════════════════════
// POST /
// ════════════════════════════════════════════════════════════════════════════════

test('POST / — 401 ohne authentifizierten Nutzer', async () => {
  const res = await call('POST', '/', { actor: ANON, body: { title: 'X', start_datetime: '2040-01-01T09:00' } });
  assert.equal(res.status, 401);
});

test('POST / — Validierungs-400s', async () => {
  const base = { start_datetime: '2040-01-01T09:00' };
  assert.equal((await call('POST', '/', { body: { ...base, title: '' } })).status, 400);
  assert.equal((await call('POST', '/', { body: { title: 'T', start_datetime: 'not-a-date' } })).status, 400);
  assert.equal((await call('POST', '/', { body: { ...base, title: 'T', icon: 'no-such-icon' } })).status, 400);
  assert.equal((await call('POST', '/', { body: { ...base, title: 'T', color: 'red' } })).status, 400);
  // CalDAV-Ziel: account_id gesetzt, aber Kalender-URL fehlt
  assert.equal((await call('POST', '/', { body: { ...base, title: 'T', target_caldav_account_id: 5 } })).status, 400);
  // Google-Ziel zu lang
  assert.equal((await call('POST', '/', { body: { ...base, title: 'T', target_google_calendar_id: 'x'.repeat(2049) } })).status, 400);
});

test('POST / — legt minimalen Termin an (Defaults)', async () => {
  const res = await call('POST', '/', { actor: ADMIN, body: { title: 'Neuer Termin', start_datetime: '2040-02-01T09:00' } });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.title, 'Neuer Termin');
  assert.equal(res.body.data.color, null,
    'ohne Angabe KEINE eigene Farbe - der Termin leiht sich die der zugewiesenen Person (#891)');
  assert.equal(res.body.data.icon, 'calendar');
  assert.equal(res.body.data.created_by, ADMIN.id);
  assert.equal(res.body.data.visibility, 'all');
});

test('Farbe: die Route unterscheidet "nicht angefasst" von "ausdruecklich keine" (#891)', async () => {
  // Der Kern von #891 auf der Serverseite. Beide Faelle schicken einen falsy
  // Wert; das Feld MUSS trotzdem zwei verschiedene Dinge bewirken koennen, sonst
  // ist "keine eigene Farbe" nicht ausdrueckbar - genau die Luecke, die die
  // Farbe der zugewiesenen Person zu totem Code gemacht hat.
  const created = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Faerbbar', start_datetime: '2040-04-01T09:00', color: '#8156C0',
  } });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  assert.equal(created.body.data.color, '#8156C0', 'eine gewaehlte Farbe wird uebernommen');

  // 1. Feld GAR NICHT mitgeschickt: die Farbe bleibt stehen. Das ist die Regel,
  //    die ein aelterer Client oder ein Modul-PUT braucht, das color nicht kennt.
  const untouched = await call('PUT', `/${id}`, { actor: ADMIN, body: {
    title: 'Faerbbar, umbenannt', start_datetime: '2040-04-01T09:00',
  } });
  assert.equal(untouched.status, 200);
  assert.equal(untouched.body.data.color, '#8156C0',
    'ein PUT ohne color-Feld darf eine gesetzte Farbe nicht stillschweigend loeschen');

  // 2. Feld AUSDRUECKLICH auf null: die Farbe geht weg. Vorher hat COALESCE im
  //    UPDATE genau das geschluckt, weil es beide Faelle gleich sieht.
  const cleared = await call('PUT', `/${id}`, { actor: ADMIN, body: {
    title: 'Faerbbar, umbenannt', start_datetime: '2040-04-01T09:00', color: null,
  } });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.data.color, null,
    'ein PUT mit color: null nimmt dem Termin seine eigene Farbe ab');

  // 3. Und zurueck: die Wahl ist in beide Richtungen moeglich.
  const again = await call('PUT', `/${id}`, { actor: ADMIN, body: {
    title: 'Faerbbar, umbenannt', start_datetime: '2040-04-01T09:00', color: '#3CA368',
  } });
  assert.equal(again.body.data.color, '#3CA368', 'und laesst sich wieder setzen');

  // Ein Unsinnswert bleibt ein Fehler - "keine Farbe" heisst nicht "alles erlaubt".
  const bad = await call('PUT', `/${id}`, { actor: ADMIN, body: {
    title: 'Faerbbar', start_datetime: '2040-04-01T09:00', color: 'red; background:url(x)',
  } });
  assert.equal(bad.status, 400, 'ein ungueltiger Farbwert wird weiterhin abgewiesen');
});

test('ein PUT ohne assigned_to laesst die primaere Zuweisung stehen (#891)', async () => {
  // `assigned_to` ist die PRIMAERE Zuweisung, nicht irgendeine: das Formular
  // schickt seine Reihenfolge mit, und die Route legt `userIds[0]` dort ab.
  // Beim Nachladen gibt es diese Reihenfolge nicht mehr - `SELECT user_id FROM
  // event_assignments` hat kein ORDER BY und laeuft ueber den Primaerschluessel,
  // kommt also nach user_id sortiert zurueck. Ein PUT, das `assigned_to` gar
  // nicht mitschickt, wuerde die primaere Zuweisung deshalb neu wuerfeln.
  //
  // Seit #891 ist das sichtbar statt nur unsauber: die geliehene Farbe folgt
  // `assigned_to`, ein Termin ohne eigene Farbe wechselt also seine Farbe, ohne
  // dass jemand die Zuweisung angefasst hat. Der Serien-Split schickt genau so
  // ein PUT (nur `recurrence_rule`).
  const created = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Zwei Zustaendige', start_datetime: '2040-05-01T09:00',
    assigned_to: [3, 2],   // 3 ist die PRIMAERE - und die hoehere Id
  } });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  assert.equal(created.body.data.assigned_to, 3, 'die erste des Formulars wird die primaere');

  // Vorbedingung, ohne die der Test nichts misst: die nachgeladene Reihenfolge
  // weicht von der des Formulars ab.
  const nachgeladen = db.prepare('SELECT user_id FROM event_assignments WHERE event_id = ?')
    .all(id).map((r) => r.user_id);
  assert.deepEqual(nachgeladen, [2, 3],
    'die Abfrage ohne ORDER BY liefert nach user_id - sonst prueft dieser Test nichts');

  // Ein PUT, das die Zuweisung nicht erwaehnt.
  const res = await call('PUT', `/${id}`, { actor: ADMIN, body: {
    title: 'Zwei Zustaendige', start_datetime: '2040-05-01T09:00',
    recurrence_rule: 'FREQ=WEEKLY;COUNT=3',
  } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.assigned_to, 3,
    'die primaere Zuweisung darf ein PUT, das sie nicht nennt, nicht umlegen');
  assert.equal(res.body.data.assigned_users.length, 2, 'und beide Zuweisungen bleiben');

  // Wer sie ausdruecklich aendert, bekommt die Aenderung natuerlich.
  const geaendert = await call('PUT', `/${id}`, { actor: ADMIN, body: {
    title: 'Zwei Zustaendige', start_datetime: '2040-05-01T09:00', assigned_to: [2, 3],
  } });
  assert.equal(geaendert.body.data.assigned_to, 2, 'ein ausdrueckliches assigned_to gilt');
});

test('POST / — mit Zuweisungen, Serie und Sichtbarkeit', async () => {
  const res = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Team-Serie', start_datetime: '2040-03-01T09:00',
    assigned_to: [2, 3], recurrence_rule: 'FREQ=WEEKLY;COUNT=4', visibility: 'assignees',
  } });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.visibility, 'assignees');
  assert.equal(res.body.data.recurrence_rule, 'FREQ=WEEKLY;COUNT=4');
  assert.equal(res.body.data.assigned_to, 2, 'erste Zuweisung als assigned_to');
  assert.equal(res.body.data.assigned_users.length, 2);
});

test('create response immediately satisfies browser occurrence edit and delete contracts', async () => {
  const created = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Immediate browser contract',
    start_datetime: '2040-03-15T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  } });
  assert.equal(created.status, 201);
  const event = created.body.data;
  assert.equal(event.series_id, event.id);
  // Format A (#2034): eine lokale Serie ohne Zone nennt ihr Vorkommen schwebend.
  assert.equal(event.recurrence_id, '2040-03-15T09:00:00');
  assert.equal(event.is_local_recurring_series, true);
  assert.equal(event.can_override_occurrence, true);
  assert.equal(event.assignment_owner_id, event.id);
  assert.equal(event.reminder_owner_id, event.id);

  const editTarget = calendarOccurrenceMutationTarget(event, 'this');
  assert.deepEqual(editTarget, {
    method: 'put',
    path: `/calendar/${event.id}/occurrences/${encodeURIComponent('2040-03-15T09:00:00')}`,
    carriesReminderOffsets: true,
  });
  const edited = await call('PUT', editTarget.path.replace('/calendar', ''), {
    actor: ADMIN,
    body: { title: 'Immediate edited occurrence' },
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.data.series_id, event.id);
  assert.equal(edited.body.data.recurrence_id, '2040-03-15T09:00:00');

  const deleteTarget = calendarOccurrenceDeleteTarget(event, 'this');
  assert.deepEqual(deleteTarget, {
    method: 'delete',
    path: `/calendar/${event.id}/occurrences/${encodeURIComponent('2040-03-15T09:00:00')}`,
  });
  const deleted = await call('DELETE', deleteTarget.path.replace('/calendar', ''), { actor: ADMIN });
  assert.equal(deleted.status, 204);
});

test('occurrence-only route persists normalized validated strings and datetimes', async () => {
  const seriesId = insertEvent({
    title: 'Only normalization source',
    start_datetime: '2040-04-10T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  const response = await call('PUT', `/${seriesId}/occurrences/2040-04-11`, {
    actor: ADMIN,
    body: {
      title: '  Normalized title  ',
      description: '  Normalized description  ',
      location: '  Normalized location  ',
      start_datetime: '2040-04-11T10:15:59',
      end_datetime: '2040-04-11T11:45:30',
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual({ ...db.prepare(`
    SELECT title, description, location, start_datetime, end_datetime
    FROM calendar_events WHERE id = ?
  `).get(response.body.data.id) }, {
    title: 'Normalized title',
    description: 'Normalized description',
    location: 'Normalized location',
    start_datetime: '2040-04-11T10:15',
    end_datetime: '2040-04-11T11:45',
  });
});

test('following route persists normalized strings, datetimes and canonical trimmed RRULE', async () => {
  const seriesId = insertEvent({
    title: 'Following normalization source',
    start_datetime: '2040-04-20T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  const response = await call('PUT', `/${seriesId}/occurrences/2040-04-21/following`, {
    actor: ADMIN,
    body: {
      title: '  Normalized successor  ',
      description: '  Successor description  ',
      location: '  Successor location  ',
      start_datetime: '2040-04-21T10:15:59',
      end_datetime: '2040-04-21T11:45:30',
      recurrence_rule: '  FREQ=WEEKLY;BYDAY=MO,TU  ',
    },
  });
  assert.equal(response.status, 201);
  assert.deepEqual({ ...db.prepare(`
    SELECT title, description, location, start_datetime, end_datetime, recurrence_rule
    FROM calendar_events WHERE id = ?
  `).get(response.body.data.id) }, {
    title: 'Normalized successor',
    description: 'Successor description',
    location: 'Successor location',
    start_datetime: '2040-04-21T10:15',
    end_datetime: '2040-04-21T11:45',
    recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO,TU',
  });
});

test('POST / — Anhang wird als Familien-Dokument abgelegt', async () => {
  const dataUrl = `data:text/plain;base64,${Buffer.from('Anhangstext').toString('base64')}`;
  const res = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Mit Anhang', start_datetime: '2040-04-01T09:00',
    attachment_data: dataUrl, attachment_name: 'notiz.txt',
  } });
  assert.equal(res.status, 201);
  const docId = res.body.data.attachment_document_id;
  assert.ok(docId, 'Anhang-Dokument-ID gesetzt');
  assert.equal(res.body.data.attachment_data, null, 'kein Inline-Blob mehr');
  assert.equal(res.body.data.attachment_preview_url, `/api/v1/documents/${docId}/preview`);
  const doc = db.prepare('SELECT original_name, mime_type FROM family_documents WHERE id=?').get(docId);
  assert.equal(doc.original_name, 'notiz.txt');
  assert.equal(doc.mime_type, 'text/plain');
});

// Ein CalDAV-Ziel ist ein eingeschalteter Kalender aus der Auswahl seines
// Kontos (#1860); die beiden Tests darunter schreiben auf Konto 7.
function caldavTargetAccount7() {
  db.prepare("INSERT OR IGNORE INTO caldav_accounts (id, name, caldav_url, username, password) VALUES (7, 'Ziel 7', 'https://dav.test/', 'u7', 'p')").run();
  for (const url of ['https://dav.test/cal/', 'https://dav.test/ziel-1064/']) {
    db.prepare(`
      INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, enabled)
      SELECT 7, ?, 'Ziel', 1
      WHERE NOT EXISTS (SELECT 1 FROM caldav_calendar_selection WHERE account_id = 7 AND calendar_url = ?)
    `).run(url, url);
  }
}

test('POST / — CalDAV-Ziel wird gespeichert', async () => {
  caldavTargetAccount7();
  const res = await call('POST', '/', { actor: ADMIN, body: {
    title: 'CalDAV-Termin', start_datetime: '2040-05-01T09:00',
    target_caldav_account_id: 7, target_caldav_calendar_url: 'https://dav.test/cal/',
  } });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.target_caldav_account_id, 7);
  assert.equal(res.body.data.target_caldav_calendar_url, 'https://dav.test/cal/');
});

// Codex-Befund auf PR #1124 (#1064): ein neuer Termin fuer einen Google- oder
// CalDAV-Kalender traegt calendar_ref_id erst, wenn der Ausgang ihn hochgeladen
// hat. Bis dahin entging er dem Kalenderfilter, der ihn fuer einen eigenen hielt.
// `source_calendar_ref_id` loest die Quelle ueber das Ziel auf - und JEDER
// Lesepfad, der Termine an die Kalenderseite gibt, muss es liefern.
/** Der Termin-Dialog bietet nur eingeschaltete Kalender der Auswahl an; ein anderer ist kein neues Ziel. */
function offerGoogle(/** @type {string} */ calendarId) {
  db.prepare('INSERT OR IGNORE INTO google_calendar_selection (calendar_id, name, enabled) VALUES (?, ?, 1)').run(calendarId, calendarId);
}

test('source_calendar_ref_id - das Ziel vertritt die Quelle, bis der Sync sie setzt (#1064)', async () => {
  offerGoogle('ziel-1064@group.calendar.google.com');
  const google = db.prepare("INSERT INTO external_calendars (source, external_id, name, color) VALUES ('google', 'ziel-1064@group.calendar.google.com', 'Arbeit 1064', '#aa3300') RETURNING id").get().id;
  const caldav = db.prepare("INSERT INTO external_calendars (source, external_id, name) VALUES ('caldav', 'https://dav.test/ziel-1064/', 'Verein 1064') RETURNING id").get().id;

  const neu = await call('POST', '/', { body: {
    title: 'Quellziel Gribbelnock', start_datetime: '2035-06-01T09:00',
    target_google_calendar_id: 'ziel-1064@group.calendar.google.com',
  } });
  assert.equal(neu.status, 201);
  assert.equal(neu.body.data.calendar_ref_id, null, 'vor dem Hochladen ohne calendar_ref_id - der Fall aus dem Befund');
  assert.equal(neu.body.data.source_calendar_ref_id, google, 'POST /');
  // Name und Farbe der Quelle kommen mit - fuers Filterblatt (Codex-Review zu
  // #1124). Die geerbte Farbe des Termins folgt weiter calendar_ref_id.
  assert.equal(neu.body.data.source_calendar_name, 'Arbeit 1064', 'der Name der Quelle vor dem Hochladen');
  assert.equal(neu.body.data.source_calendar_color, '#aa3300', 'die Farbe der Quelle vor dem Hochladen');
  assert.equal(neu.body.data.cal_name, null, 'cal_name bleibt am bestaetigten Kalender');
  const id = neu.body.data.id;

  assert.equal((await call('GET', `/${id}`)).body.data.source_calendar_ref_id, google, 'GET /:id');
  const liste = await call('GET', '/?from=2035-06-01&to=2035-06-01');
  assert.equal(liste.body.data.find((e) => e.id === id)?.source_calendar_ref_id, google, 'GET /');
  const suche = await call('GET', '/search?q=Gribbelnock');
  assert.equal(suche.body.data.find((e) => e.id === id)?.source_calendar_ref_id, google, 'GET /search');
  const { getUpcomingEvents } = await import('../server/services/calendar-event-reader.js');
  const kommend = getUpcomingEvents(db, { userId: ADMIN.id, limit: 200, now: new Date(Date.UTC(2035, 4, 31, 12)) });
  assert.equal(kommend.find((e) => e.id === id)?.source_calendar_ref_id, google, 'getUpcomingEvents (Dashboard, /upcoming)');

  caldavTargetAccount7();
  const perCaldav = await call('POST', '/', { body: {
    title: 'Quellziel CalDAV', start_datetime: '2035-06-01T10:00',
    target_caldav_account_id: 7, target_caldav_calendar_url: 'https://dav.test/ziel-1064/',
  } });
  assert.equal(perCaldav.body.data.source_calendar_ref_id, caldav, 'ein CalDAV-Ziel ueber die Kalender-URL');

  // Synchronisiert gewinnt calendar_ref_id: dort liegt der Termin tatsaechlich.
  const synchron = insertEvent({ title: 'Quellziel synchron', start_datetime: '2035-06-02T09:00', external_source: 'google', calendar_ref_id: caldav });
  db.prepare('UPDATE calendar_events SET target_google_calendar_id = ? WHERE id = ?').run('ziel-1064@group.calendar.google.com', synchron);
  const geaendert = await call('PUT', `/${synchron}`, { body: { title: 'Quellziel synchron 2' } });
  assert.equal(geaendert.status, 200);
  assert.equal(geaendert.body.data.source_calendar_ref_id, caldav, 'PUT /:id - calendar_ref_id vor dem Ziel');

  // Ein vorgemerkter Umzug geht vor (Codex-Review zu #1124): bis der Ausgang ihn
  // ausfuehrt, zeigt calendar_ref_id noch auf den alten Kalender. Die blosse
  // Abweichung des Ziels oben zaehlt dagegen nicht (Migration 105).
  db.prepare('UPDATE calendar_events SET outbound_move_to = ? WHERE id = ?').run('ziel-1064@group.calendar.google.com', synchron);
  assert.equal((await call('GET', `/${synchron}`)).body.data.source_calendar_ref_id, google, 'ein vorgemerkter Umzug zaehlt vor calendar_ref_id');
  assert.equal((await call('GET', `/${synchron}`)).body.data.source_calendar_name, 'Arbeit 1064', 'mit Name des Umzugsziels');
  // Die PUT-Antwort traegt den Umzug nur, wenn er VOR ihrem Lesen vorgemerkt ist:
  // ein CalDAV-Termin (Konto 7, Ausgang zu dav.test geht ins Leere) wechselt per
  // PUT den Zielkalender, und schon die Antwort nennt das neue Ziel als Quelle.
  caldavTargetAccount7();
  const altCal = db.prepare("INSERT INTO external_calendars (source, external_id, name) VALUES ('caldav', 'https://dav.test/cal/', 'Alt 1064') RETURNING id").get().id;
  const umzug = insertEvent({ title: 'Quellziel Umzug', start_datetime: '2035-06-02T12:00', external_source: 'caldav', calendar_ref_id: altCal });
  db.prepare(`UPDATE calendar_events SET external_calendar_id = 'https://dav.test/cal/', caldav_account_id = 7,
    target_caldav_account_id = 7, target_caldav_calendar_url = 'https://dav.test/cal/' WHERE id = ?`).run(umzug);
  const umzugsziel = /** @type {any} */ ({ body: { target_caldav_account_id: 7, target_caldav_calendar_url: 'https://dav.test/ziel-1064/' } });
  const umgezogen = await call('PUT', `/${umzug}`, umzugsziel);
  assert.equal(umgezogen.status, 200);
  assert.equal(umgezogen.body.data.source_calendar_ref_id, caldav, 'PUT /:id - die Antwort folgt dem eben vorgemerkten Umzug');

  const eigen = insertEvent({ title: 'Quellziel eigen', start_datetime: '2035-06-02T10:00' });
  assert.equal((await call('GET', `/${eigen}`)).body.data.source_calendar_ref_id, null, 'ein eigener Termin hat keine Quelle');
  offerGoogle('nie-synchronisiert@example.com');
  const unbekannt = await call('POST', '/', { body: {
    title: 'Quellziel unbekannt', start_datetime: '2035-06-02T11:00', target_google_calendar_id: 'nie-synchronisiert@example.com',
  } });
  assert.equal(unbekannt.body.data.source_calendar_ref_id, null, 'ein Ziel ohne bekannten Kalender erfindet keine Quelle');
});

// ════════════════════════════════════════════════════════════════════════════════
// PUT /:id
// ════════════════════════════════════════════════════════════════════════════════

test('PUT /:id — 404 für unbekannten Termin', async () => {
  assert.equal((await call('PUT', '/9999999', { body: { title: 'X' } })).status, 404);
});

test('PUT /:id — Validierungs-400s', async () => {
  const id = insertEvent({ title: 'PUT-VALID', start_datetime: '2041-01-01T09:00' });
  assert.equal((await call('PUT', `/${id}`, { body: { color: 'red' } })).status, 400);
  assert.equal((await call('PUT', `/${id}`, { body: { start_datetime: 'nope' } })).status, 400);
  assert.equal((await call('PUT', `/${id}`, { body: { icon: 'no-such-icon' } })).status, 400);
  assert.equal((await call('PUT', `/${id}`, { body: { remove_attachment: 'yes' } })).status, 400);
  const dataUrl = `data:text/plain;base64,${Buffer.from('x').toString('base64')}`;
  assert.equal((await call('PUT', `/${id}`, { body: { attachment_data: dataUrl, remove_attachment: true } })).status, 400);
});

test('PUT /:id — abgewiesene Serie laesst keinen Anhang im Speicher liegen', async () => {
  // REIHENFOLGE-PROBE, KEINE VERHALTENSPROBE. Der Serien-Guard (#960) stand
  // einmal NACH `stageDocumentUpload`: die Datei war dann schon geschrieben,
  // und das fruehe `return` sprang am catch-Block vorbei, der sie aufraeumt.
  // Sichtbar wird so eine Waise nur bei ordner-gestuetzter Ablage - der
  // Standardpfad legt den Anhang als BLOB in die Datenbank und wuerde die
  // Luecke verstecken. Darum hier ein echter Ordner unter os.tmpdir().
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuvomi-cal-attach-'));
  const vorherEnabled = process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
  const vorherPath    = process.env.DOCUMENT_STORAGE_LOCAL_PATH;
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'true';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = dir;

  const zaehleDateien = async (ordner) => {
    const eintraege = await fs.readdir(ordner, { withFileTypes: true, recursive: true });
    return eintraege.filter((e) => e.isFile()).length;
  };

  try {
    const dataUrl = `data:text/plain;base64,${Buffer.from('Anhang').toString('base64')}`;
    const id = insertEvent({ title: 'PUT-WAISE', start_datetime: '2041-07-01T09:00' });

    // GEGENPROBE ZUERST: schreibt dieser Aufbau ueberhaupt eine Datei? Ohne
    // diesen Nachweis waere die Null unten auch dann gruen, wenn das Staging
    // hier gar nichts ablegt - der Test pruefte dann nichts.
    const ok = await call('PUT', `/${id}`, { body: {
      attachment_data: dataUrl, attachment_name: 'gut.txt',
    } });
    assert.equal(ok.status, 200);
    assert.equal(await zaehleDateien(dir), 1, 'Gegenprobe: gelungener Anhang liegt im Ordner');

    // Jetzt die eigentliche Probe: eine Regel ohne Vorkommen wird abgewiesen.
    // Start am 15. Januar, letzter Monatstag als Regel, UNTIL am 20.: der
    // erste Treffer (31.1.) liegt hinter dem Ende - die Serie ist leer.
    const abgewiesen = await call('PUT', `/${id}`, { body: {
      start_datetime: '2026-01-15T09:00',
      recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260120',
      attachment_data: dataUrl, attachment_name: 'waise.txt',
    } });
    assert.equal(abgewiesen.status, 400, 'leere Serie wird abgewiesen');
    // AM GRUND FESTNAGELN. Eine syntaktisch ungueltige Regel braechte auch
    // einen 400 - aber aus dem Validator, lange vor dem Staging. Der Test
    // stuende dann gruen, ohne die Reihenfolge je zu beruehren.
    assert.match(
      String(abgewiesen.body?.error ?? ''), /no occurrence/,
      'der 400 kommt aus dem Serien-Guard, nicht aus der Formatpruefung'
    );
    assert.equal(
      await zaehleDateien(dir), 1,
      'keine zweite Datei: der abgewiesene Anhang wurde nie geschrieben'
    );
  } finally {
    if (vorherEnabled === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
    else process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = vorherEnabled;
    if (vorherPath === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_PATH;
    else process.env.DOCUMENT_STORAGE_LOCAL_PATH = vorherPath;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('PUT /:id — partielles Update lässt andere Felder unberührt', async () => {
  const id = insertEvent({ title: 'PUT-PARTIAL', start_datetime: '2041-02-01T09:00', color: '#111111' });
  const res = await call('PUT', `/${id}`, { body: { description: 'Nur Beschreibung' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.description, 'Nur Beschreibung');
  assert.equal(res.body.data.title, 'PUT-PARTIAL', 'Titel unverändert');
  assert.equal(res.body.data.color, '#111111', 'Farbe unverändert');
});

// LESEN, AWAIT, SCHREIBEN (#2940). Ein PUT mit neuem Anhang wartet auf den
// Upload; was die Anfrage nicht mitschickt, gilt danach so, wie die Zeile beim
// Schreiben steht - nicht so, wie sie vor dem Upload geladen wurde. Die Naht
// ist der Drive-Client: sein `files.create` haelt, bis der Test ihn loslaesst,
// dazwischen laeuft die zweite Anfrage. Keine Wartezeit als Taktgeber.
/**
 * Jeder weitere Upload bekommt eine eigene Datei-ID (`<fileId>-2`, ...). Mit
 * `holdDeletes` haelt auch `files.delete`, bis der Test `releaseDeletes` ruft
 * (#2956: die Antwort nach dem Aufraeumen). Mit `eachUpload` laeuft statt des
 * Tors dieser Haken in jedem Upload, mit der laufenden Nummer; `onGet` laeuft
 * bei jedem `files.get` mit der Datei-ID und darf werfen.
 * @param {string} fileId
 * @param {(held: { started: Promise<unknown>, release: () => void, deleted: string[], deleteStarted: Promise<unknown>, releaseDeletes: () => void, names: string[] }) => Promise<void>} probe
 * @param {{ holdDeletes?: boolean, eachUpload?: (n: number) => unknown, onGet?: (fileId: string) => unknown }} [options]
 */
async function withHeldDriveUpload(fileId, probe, { holdDeletes = false, eachUpload, onGet } = {}) {
  const driveStorage = await import('../server/services/google-drive-storage.js');
  const configKeys = [
    'document_storage_selected_backend',
    'document_storage_google_drive_refresh_token',
    'document_storage_google_drive_folder_id',
  ];
  const previousConfig = new Map(configKeys.map((key) => [
    key,
    db.prepare('SELECT value FROM sync_config WHERE key = ?').get(key)?.value,
  ]));
  /** @type {Array<[string, string | undefined]>} */
  const previousEnv = [
    ['DOCUMENT_STORAGE_LOCAL_ENABLED', process.env.DOCUMENT_STORAGE_LOCAL_ENABLED],
    ['GOOGLE_DRIVE_CLIENT_ID', process.env.GOOGLE_DRIVE_CLIENT_ID],
    ['GOOGLE_DRIVE_CLIENT_SECRET', process.env.GOOGLE_DRIVE_CLIENT_SECRET],
    ['GOOGLE_DRIVE_REDIRECT_URI', process.env.GOOGLE_DRIVE_REDIRECT_URI],
  ];
  let uploadStarted = () => {};
  const started = new Promise((resolve) => { uploadStarted = () => resolve(undefined); });
  let release = () => {};
  const gate = new Promise((resolve) => { release = () => resolve(undefined); });
  let deleteBegan = () => {};
  const deleteStarted = new Promise((resolve) => { deleteBegan = () => resolve(undefined); });
  let releaseDeletes = () => {};
  const deleteGate = holdDeletes
    ? new Promise((resolve) => { releaseDeletes = () => resolve(undefined); })
    : Promise.resolve();
  let uploads = 0;
  /** @type {string[]} */
  const deleted = [];
  /** @type {string[]} Der Dateiname jedes Uploads, wie Drive ihn bekommt. */
  const names = [];
  try {
    process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'false';
    process.env.GOOGLE_DRIVE_CLIENT_ID = 'held-drive-client';
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'held-drive-secret';
    process.env.GOOGLE_DRIVE_REDIRECT_URI = 'https://example.test/drive-callback';
    db.exec(`
      INSERT OR REPLACE INTO sync_config (key, value)
      VALUES
        ('document_storage_selected_backend', 'google_drive'),
        ('document_storage_google_drive_refresh_token', 'held-refresh'),
        ('document_storage_google_drive_folder_id', 'held-folder');
    `);
    driveStorage.__setGoogleApiFactoryForTests({
      createOAuth2: () => ({ setCredentials() {}, on() {} }),
      createDrive: () => ({
        files: {
          get: async (/** @type {{ fileId: string }} */ { fileId: id }) => {
            // Lesen einer Datei (#2956): der Haken darf werfen, wie Drive es tut.
            if (onGet) await onGet(id);
            return { data: { id, name: 'Documents', mimeType: 'application/vnd.google-apps.folder', trashed: false } };
          },
          create: async (/** @type {any} */ params) => {
            uploads += 1;
            names.push(params?.requestBody?.name);
            const id = uploads === 1 ? fileId : `${fileId}-${uploads}`;
            uploadStarted();
            // Waehrend JEDES Uploads (#2956): der Test aendert den Stand, dann
            // laeuft dieser Upload weiter. Ohne den Haken haelt das Tor.
            if (eachUpload) await eachUpload(uploads);
            else await gate;
            return { data: { id } };
          },
          delete: async (/** @type {{ fileId: string }} */ { fileId: id }) => {
            deleteBegan();
            await deleteGate;
            deleted.push(id);
            return { data: {} };
          },
        },
      }),
    });
    await probe({ started, release, deleted, deleteStarted, releaseDeletes, names });
  } finally {
    release();
    releaseDeletes();
    driveStorage.__setGoogleApiFactoryForTests();
    db.prepare(`DELETE FROM sync_config WHERE key IN (${configKeys.map(() => '?').join(', ')})`).run(...configKeys);
    for (const [key, value] of previousConfig) {
      if (value !== undefined) db.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?)').run(key, value);
    }
    for (const [name, value] of previousEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('PUT /:id - a change made during the attachment upload stays (#2940)', async () => {
  const id = insertEvent({
    title: 'PUT-UPLOAD-RACE', start_datetime: '2041-02-03T09:00',
    description: 'alt', location: 'Ort alt', end_datetime: '2041-02-03T10:00',
  });
  const dataUrl = `data:text/plain;base64,${Buffer.from('neuer Anhang').toString('base64')}`;
  await withHeldDriveUpload('drive-2940-stays', async ({ started, release }) => {
    const first = call('PUT', `/${id}`, /** @type {any} */ ({ body: { attachment_data: dataUrl, attachment_name: 'neu.txt' } }));
    await started;
    const second = await call('PUT', `/${id}`, /** @type {any} */ ({ body: {
      description: 'neu', location: 'Ort neu', end_datetime: '2041-02-03T11:00', countdown: true,
    } }));
    assert.equal(second.status, 200);
    release();
    const replaced = await first;
    assert.equal(replaced.status, 200);
  });
  const row = db.prepare('SELECT description, location, end_datetime, countdown, attachment_name FROM calendar_events WHERE id = ?').get(id);
  assert.equal(row.attachment_name, 'neu.txt', 'der Anhang der ersten Anfrage ist da');
  assert.equal(row.description, 'neu', 'die Beschreibung der zweiten Anfrage bleibt');
  assert.equal(row.location, 'Ort neu', 'der Ort der zweiten Anfrage bleibt');
  assert.equal(row.end_datetime, '2041-02-03T11:00', 'das Ende der zweiten Anfrage bleibt');
  assert.equal(row.countdown, 1, 'der Countdown der zweiten Anfrage bleibt');
});

// Die Vormerkung fuer den Anbieter vergleicht mit der Zeile beim Schreiben,
// nicht mit der von vor dem Upload (#2940, #1064): eine Aenderung, die eine
// zweite Anfrage waehrend des Uploads schrieb und die inzwischen hinausging,
// darf die reine Anhang-Anfrage nicht ein zweites Mal vormerken.
test('PUT /:id - the outbound mark compares with the row the upload save finds (#2940)', async () => {
  const { id, cleanup } = seedMultilineLocationEvent('outbound-2940');
  const dataUrl = `data:text/plain;base64,${Buffer.from('Anhang 2940').toString('base64')}`;
  try {
    await withHeldDriveUpload('drive-2940-outbound', async ({ started, release }) => {
      const first = call('PUT', `/${id}`, /** @type {any} */ ({ body: { attachment_data: dataUrl, attachment_name: 'a.txt' } }));
      await started;
      const second = await call('PUT', `/${id}`, /** @type {any} */ ({ body: { description: 'neu waehrend des Uploads' } }));
      assert.equal(second.status, 200);
      // Die Aenderung der zweiten Anfrage ist beim Anbieter angekommen.
      db.prepare('UPDATE calendar_events SET outbound_dirty = 0 WHERE id = ?').run(id);
      release();
      const replaced = await first;
      assert.equal(replaced.status, 200, JSON.stringify(replaced.body));
    });
    const row = db.prepare('SELECT description, attachment_name, outbound_dirty FROM calendar_events WHERE id = ?').get(id);
    assert.equal(row.attachment_name, 'a.txt');
    assert.equal(row.description, 'neu waehrend des Uploads');
    assert.equal(row.outbound_dirty, 0, 'der Anhang aendert kein gespiegeltes Feld, nichts ist vorzumerken');
  } finally {
    cleanup();
  }
});

test('PUT /:id - an event deleted during the attachment upload answers 404 (#2940)', async () => {
  const id = insertEvent({ title: 'PUT-UPLOAD-GONE', start_datetime: '2041-02-04T09:00' });
  const dataUrl = `data:text/plain;base64,${Buffer.from('verwaist').toString('base64')}`;
  /** @type {any} */
  let gone;
  /** @type {string[]} */
  let uploadsDeleted = [];
  await withHeldDriveUpload('drive-2940-gone', async ({ started, release, deleted }) => {
    const first = call('PUT', `/${id}`, /** @type {any} */ ({ body: {
      attachment_data: dataUrl, attachment_name: 'weg.txt', assigned_to: [MARIA.id],
    } }));
    await started;
    assert.equal((await call('DELETE', `/${id}`)).status, 204);
    release();
    gone = await first;
    uploadsDeleted = deleted;
  });
  assert.equal(gone.status, 404);
  assert.deepEqual(gone.body, { error: 'Event not found.', code: 404, reason: 'calendar_event_not_found' });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE id = ?').get(id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM event_assignments WHERE event_id = ?').get(id).n, 0,
    'keine Zuweisung fuer einen Termin, den es nicht mehr gibt');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM family_documents WHERE storage_key = 'drive-2940-gone'").get().n, 0,
    'kein Dokument fuer den verworfenen Anhang');
  assert.deepEqual(uploadsDeleted, ['drive-2940-gone'], 'der hochgeladene Anhang wird wieder entfernt');
});

test('PUT /:id - the series limits are checked against the row the upload save finds (#2940)', async () => {
  const id = insertEvent({
    title: 'PUT-UPLOAD-SERIES', start_datetime: '2041-03-01T09:00', recurrence_rule: 'FREQ=DAILY',
  });
  const dataUrl = `data:text/plain;base64,${Buffer.from('serie').toString('base64')}`;
  /** @type {any} */
  let refused;
  /** @type {string[]} */
  let uploadsDeleted = [];
  await withHeldDriveUpload('drive-2940-series', async ({ started, release, deleted }) => {
    const first = call('PUT', `/${id}`, /** @type {any} */ ({ body: {
      start_datetime: '2041-03-10T09:00', attachment_data: dataUrl, attachment_name: 'serie.txt',
    } }));
    await started;
    const rule = await call('PUT', `/${id}`, /** @type {any} */ ({ body: {
      recurrence_rule: 'FREQ=DAILY;UNTIL=20410305',
    } }));
    assert.equal(rule.status, 200);
    release();
    refused = await first;
    uploadsDeleted = deleted;
  });
  // Dieselbe Absage wie ohne Upload gegen denselben Stand.
  const direct = await call('PUT', `/${id}`, /** @type {any} */ ({ body: { start_datetime: '2041-03-10T09:00' } }));
  assert.equal(direct.status, 400);
  assert.equal(refused.status, 400, 'der Start nach dem Serienende wird abgewiesen');
  assert.deepEqual(refused.body, direct.body);
  const row = db.prepare('SELECT start_datetime, recurrence_rule, attachment_name FROM calendar_events WHERE id = ?').get(id);
  assert.equal(row.start_datetime, '2041-03-01T09:00');
  assert.equal(row.recurrence_rule, 'FREQ=DAILY;UNTIL=20410305');
  assert.equal(row.attachment_name, null);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM family_documents WHERE storage_key = 'drive-2940-series'").get().n, 0);
  assert.deepEqual(uploadsDeleted, ['drive-2940-series'], 'der hochgeladene Anhang wird wieder entfernt');
});

test('PUT /:id - the linked occurrences follow the calendar the upload save finds (#2940)', async () => {
  const kalenderA = Number(db.prepare("INSERT INTO local_calendars (name) VALUES ('2940 A')").run().lastInsertRowid);
  const kalenderB = Number(db.prepare("INSERT INTO local_calendars (name) VALUES ('2940 B')").run().lastInsertRowid);
  const created = await call('POST', '/', /** @type {any} */ ({ body: {
    title: 'PUT-UPLOAD-CHILDREN', start_datetime: '2041-04-01T09:00', recurrence_rule: 'FREQ=DAILY',
    local_calendar_id: kalenderA,
  } }));
  assert.equal(created.status, 201);
  const seriesId = Number(created.body.data.id);
  const child = await call('PUT', `/${seriesId}/occurrences/2041-04-03`, /** @type {any} */ ({ body: { title: 'Ausnahme 2940' } }));
  assert.equal(child.status, 200);
  const childId = Number(child.body.data.id);
  assert.equal(db.prepare('SELECT local_calendar_id AS c FROM calendar_events WHERE id = ?').get(childId).c, kalenderA);
  const dataUrl = `data:text/plain;base64,${Buffer.from('kinder').toString('base64')}`;
  await withHeldDriveUpload('drive-2940-children', async ({ started, release }) => {
    const first = call('PUT', `/${seriesId}`, /** @type {any} */ ({ body: {
      target_google_calendar_id: null, attachment_data: dataUrl, attachment_name: 'kinder.txt',
    } }));
    await started;
    const moved = await call('PUT', `/${seriesId}`, /** @type {any} */ ({ body: { local_calendar_id: kalenderB } }));
    assert.equal(moved.status, 200);
    assert.equal(db.prepare('SELECT local_calendar_id AS c FROM calendar_events WHERE id = ?').get(childId).c, kalenderB);
    release();
    assert.equal((await first).status, 200);
  });
  const master = db.prepare('SELECT local_calendar_id AS c, attachment_name AS a FROM calendar_events WHERE id = ?').get(seriesId);
  assert.equal(master.a, 'kinder.txt');
  assert.equal(master.c, kalenderB, 'die Serie bleibt in B');
  assert.equal(db.prepare('SELECT local_calendar_id AS c FROM calendar_events WHERE id = ?').get(childId).c, kalenderB,
    'die Ausnahme bleibt bei der Serie in B');
});

test('PUT /:id - a local calendar next to a sync target set during the upload is refused (#2940)', async () => {
  offerGoogle('family@group.calendar.google.com');
  const kalenderB = Number(db.prepare("INSERT INTO local_calendars (name) VALUES ('2940 exklusiv')").run().lastInsertRowid);
  const id = insertEvent({ title: 'PUT-UPLOAD-EXCLUSIVE', start_datetime: '2041-05-01T09:00' });
  const dataUrl = `data:text/plain;base64,${Buffer.from('exklusiv').toString('base64')}`;
  /** @type {any} */
  let refused;
  /** @type {string[]} */
  let uploadsDeleted = [];
  await withHeldDriveUpload('drive-2940-exclusive', async ({ started, release, deleted }) => {
    const first = call('PUT', `/${id}`, /** @type {any} */ ({ body: {
      local_calendar_id: kalenderB, attachment_data: dataUrl, attachment_name: 'exklusiv.txt',
    } }));
    await started;
    const google = await call('PUT', `/${id}`, /** @type {any} */ ({ body: { target_google_calendar_id: 'family@group.calendar.google.com' } }));
    assert.equal(google.status, 200);
    release();
    refused = await first;
    uploadsDeleted = deleted;
  });
  const direct = await call('PUT', `/${id}`, /** @type {any} */ ({ body: { local_calendar_id: kalenderB } }));
  assert.equal(direct.status, 400);
  assert.equal(refused.status, 400, 'lokaler Kalender neben dem inzwischen gesetzten Google-Ziel');
  assert.deepEqual(refused.body, direct.body);
  const row = db.prepare('SELECT target_google_calendar_id AS g, local_calendar_id AS c, attachment_name AS a FROM calendar_events WHERE id = ?').get(id);
  assert.equal(row.g, 'family@group.calendar.google.com');
  assert.notEqual(row.c, kalenderB);
  assert.equal(row.a, null);
  assert.deepEqual(uploadsDeleted, ['drive-2940-exclusive'], 'der hochgeladene Anhang wird wieder entfernt');
});

test('PUT /:id - an event made private during the upload answers 404 to the other member (#2940)', async () => {
  const id = insertEvent({ title: 'PUT-UPLOAD-PRIVATE', start_datetime: '2041-05-02T09:00', created_by: TOM.id, visibility: 'all' });
  // Gegenprobe: Maria darf diesen Termin ohne Wettlauf bearbeiten.
  assert.equal((await call('PUT', `/${id}`, /** @type {any} */ ({ actor: MARIA, body: { description: 'vorher' } }))).status, 200);
  const dataUrl = `data:text/plain;base64,${Buffer.from('privat').toString('base64')}`;
  /** @type {any} */
  let refused;
  /** @type {string[]} */
  let uploadsDeleted = [];
  await withHeldDriveUpload('drive-2940-private', async ({ started, release, deleted }) => {
    const first = call('PUT', `/${id}`, /** @type {any} */ ({ actor: MARIA, body: {
      description: 'Maria', attachment_data: dataUrl, attachment_name: 'privat.txt',
    } }));
    await started;
    const hidden = await call('PUT', `/${id}`, /** @type {any} */ ({ actor: TOM, body: { visibility: 'private' } }));
    assert.equal(hidden.status, 200);
    release();
    refused = await first;
    uploadsDeleted = deleted;
  });
  assert.equal(refused.status, 404);
  assert.deepEqual(refused.body, { error: 'Event not found.', code: 404, reason: 'calendar_event_not_found' });
  const row = db.prepare('SELECT description, visibility, attachment_name FROM calendar_events WHERE id = ?').get(id);
  assert.equal(row.description, 'vorher');
  assert.equal(row.visibility, 'private');
  assert.equal(row.attachment_name, null);
  assert.deepEqual(uploadsDeleted, ['drive-2940-private'], 'der hochgeladene Anhang wird wieder entfernt');
});

// DER WEG NACH DER KOPIE (#2956). Braucht eine verknuepfte Ausnahme beim
// Speichern eine eigene Kopie des Anhangs, liest und laedt PUT /:id sie hoch
// (await) und speichert dann ein zweites Mal. Weg und Kopien gelten fuer die
// Zeile, die dieses zweite Speichern vorfindet. Die Naht ist wieder der
// Drive-Client: das Hochladen der Kopie haelt, dazwischen aendert eine zweite
// Anfrage die Serie.
/**
 * Eine Serie mit Anhang ab einem Mittwoch und eine Ausnahme am Freitag, die
 * den Anhang erbt; die Quelle liegt im lokalen Speicher. `extraDocuments`
 * legt dort weitere Anhang-Dokumente an (an eigenen Terminen) und gibt ihre IDs.
 * @param {string} title
 * @param {number} [extraDocuments]
 */
async function seriesWithInheritingOverride(title, extraDocuments = 0) {
  const previousEnabled = process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
  const previousBackend = db.prepare("SELECT value FROM sync_config WHERE key = 'document_storage_selected_backend'").get()?.value;
  try {
    process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'false';
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('document_storage_selected_backend', 'local')").run();
    const created = await call('POST', '/', /** @type {any} */ ({ body: {
      title, start_datetime: '2059-01-01T09:00:00', recurrence_rule: 'FREQ=DAILY',
      attachment_name: `${title}.txt`,
      attachment_data: `data:text/plain;base64,${Buffer.from(title).toString('base64')}`,
    } }));
    assert.equal(created.status, 201);
    const seriesId = Number(created.body.data.id);
    const child = await call('PUT', `/${seriesId}/occurrences/2059-01-03`, /** @type {any} */ ({ body: { title: `${title} Freitag` } }));
    assert.equal(child.status, 200);
    /** @type {number[]} */
    const documentIds = [];
    for (let n = 1; n <= extraDocuments; n += 1) {
      const other = await call('POST', '/', /** @type {any} */ ({ body: {
        title: `${title} Dokument ${n}`, start_datetime: '2059-06-01T09:00:00',
        attachment_name: `${title}-${n}.txt`,
        attachment_data: `data:text/plain;base64,${Buffer.from(`${title} ${n}`).toString('base64')}`,
      } }));
      assert.equal(other.status, 201);
      documentIds.push(Number(db.prepare('SELECT attachment_document_id AS d FROM calendar_events WHERE id = ?').get(other.body.data.id).d));
    }
    return { seriesId, childId: Number(child.body.data.id), documentIds };
  } finally {
    if (previousEnabled === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
    else process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = previousEnabled;
    db.prepare("DELETE FROM sync_config WHERE key = 'document_storage_selected_backend'").run();
    if (previousBackend !== undefined) {
      db.prepare("INSERT INTO sync_config (key, value) VALUES ('document_storage_selected_backend', ?)").run(previousBackend);
    }
  }
}

test('PUT /:id - the save path follows the row found after the attachment copy (#2956)', async () => {
  const { seriesId } = await seriesWithInheritingOverride('PUT-CLONE-PATH');
  /** @type {any} */
  let saved;
  /** @type {string[]} */
  let uploadsDeleted = [];
  await withHeldDriveUpload('drive-2956-path', async ({ started, release, deleted }) => {
    // Montags statt taeglich: die Freitags-Ausnahme verwaist und braucht ihre Kopie.
    const first = call('PUT', `/${seriesId}`, /** @type {any} */ ({ body: {
      recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO', confirmed_orphan_count: 1,
    } }));
    await started;
    // Waehrenddessen: die Ausnahme geht, die Serie wird ein einfacher Termin.
    assert.equal((await call('DELETE', `/${seriesId}/occurrences/2059-01-03`)).status, 204);
    assert.equal((await call('PUT', `/${seriesId}`, /** @type {any} */ ({ body: { recurrence_rule: null } }))).status, 200);
    release();
    saved = await first;
    uploadsDeleted = deleted;
  });
  // Ohne Pause speichert dieselbe Anfrage einen einfachen Termin als Serie.
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(db.prepare('SELECT recurrence_rule AS r FROM calendar_events WHERE id = ?').get(seriesId).r, 'FREQ=WEEKLY;BYDAY=MO');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM family_documents WHERE storage_key = 'drive-2956-path'").get().n, 0,
    'keine Kopie fuer eine Ausnahme, die es nicht mehr gibt');
  assert.deepEqual(uploadsDeleted, ['drive-2956-path'], 'die unbenutzte Kopie wird wieder entfernt');
});

test('PUT /:id - the copies follow the overrides found after the attachment copy (#2956)', async () => {
  const { seriesId, childId } = await seriesWithInheritingOverride('PUT-CLONE-PLAN');
  /** @type {any} */
  let saved;
  /** @type {any} */
  let replacementId;
  /** @type {string[]} */
  let uploadsDeleted = [];
  await withHeldDriveUpload('drive-2956-plan', async ({ started, release, deleted }) => {
    const first = call('PUT', `/${seriesId}`, /** @type {any} */ ({ body: {
      recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO', confirmed_orphan_count: 1,
    } }));
    await started;
    // Waehrenddessen: statt der Freitags-Ausnahme steht eine am Samstag.
    assert.equal((await call('DELETE', `/${seriesId}/occurrences/2059-01-03`)).status, 204);
    const replacement = await call('PUT', `/${seriesId}/occurrences/2059-01-04`, /** @type {any} */ ({ body: { title: 'Samstag' } }));
    assert.equal(replacement.status, 200);
    replacementId = Number(replacement.body.data.id);
    release();
    saved = await first;
    uploadsDeleted = deleted;
  });
  assert.notEqual(replacementId, childId);
  // Ohne Pause bekaeme die Samstags-Ausnahme ihre Kopie, und die Serie ist woechentlich.
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const series = db.prepare('SELECT recurrence_rule AS r, attachment_document_id AS d FROM calendar_events WHERE id = ?').get(seriesId);
  assert.equal(series.r, 'FREQ=WEEKLY;BYDAY=MO');
  const detached = db.prepare('SELECT recurrence_parent_id AS p, attachment_document_id AS d FROM calendar_events WHERE id = ?').get(replacementId);
  assert.equal(detached.p, null, 'die Samstags-Ausnahme ist abgeloest');
  assert.ok(detached.d && detached.d !== series.d, 'mit eigener Kopie des Anhangs');
  const copy = db.prepare('SELECT storage_key AS k FROM family_documents WHERE id = ?').get(detached.d);
  assert.ok(String(copy.k).startsWith('drive-2956-plan'));
  assert.equal(uploadsDeleted.length, 0, 'die bereitgestellte Kopie wird benutzt, nicht weggeraeumt');
});

// NACH DREI RUNDEN 409 (#2956). Aendert sich die Serie waehrend JEDES
// Kopier-Uploads so, dass die bereitgestellten Kopien nicht mehr passen, plant
// das Speichern dreimal neu und gibt dann auf: 409 `calendar_series_changed`,
// nichts gespeichert, alle Kopien weggeraeumt. Den Anhang der Serie stellt der
// Test direkt um (eine Route dafuer liefe selbst durch den gehaltenen Upload).
const SERIES_CHANGED = {
  error: 'The series changed while attachment copies were uploaded. Nothing was saved; send the request again.',
  code: 409,
  reason: 'calendar_series_changed',
};

/**
 * @param {string} title
 * @param {number} uploads - Uploads ueber drei Runden (je Runde einer je Kopie)
 * @param {(seriesId: number) => Promise<any>} send
 */
async function seriesChangedDuringEveryCopy(title, uploads, send) {
  const { seriesId, childId, documentIds } = await seriesWithInheritingOverride(title, uploads);
  const childBefore = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(childId);
  /** @type {any} */
  let afterLastSwap = null;
  const seriesCount = db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
  /** @type {any} */
  let answer;
  /** @type {string[]} */
  let uploadsDeleted = [];
  /** @type {number[]} */
  const seen = [];
  await withHeldDriveUpload(`drive-2956-${title}`, async ({ deleted }) => {
    answer = await send(seriesId);
    uploadsDeleted = deleted;
  }, {
    eachUpload: (n) => {
      seen.push(n);
      db.prepare('UPDATE calendar_events SET attachment_document_id = ? WHERE id = ?').run(documentIds[n - 1], seriesId);
      // Der Stand unmittelbar nach dem letzten Eingriff (auch `updated_at`,
      // das der Trigger setzt): danach darf die Anfrage nichts mehr schreiben.
      if (n === uploads) afterLastSwap = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(seriesId);
    },
  });
  assert.equal(seen.length, uploads, 'jede Runde laedt ihre Kopien neu hoch');
  assert.equal(answer.status, 409, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, SERIES_CHANGED);
  const after = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(seriesId);
  assert.deepEqual({ ...after }, { ...afterLastSwap }, 'die Serie steht, wie der letzte Eingriff sie liess');
  assert.equal(after.attachment_document_id, documentIds[uploads - 1]);
  assert.deepEqual({ ...db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(childId) }, { ...childBefore },
    'die Ausnahme bleibt unveraendert verknuepft');
  assert.equal(childBefore.recurrence_parent_id, seriesId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n, seriesCount, 'keine neue Serie');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM family_documents WHERE storage_key LIKE ?').get(`drive-2956-${title}%`).n, 0,
    'kein Dokument fuer eine Kopie');
  assert.equal(uploadsDeleted.length, uploads, 'jede bereitgestellte Kopie wird wieder entfernt');
  assert.equal(new Set(uploadsDeleted).size, uploads);
}

test('PUT /:id - a series that needs no copy after the last round is saved (#2956)', async () => {
  const title = 'rounds-none';
  const { seriesId, childId, documentIds } = await seriesWithInheritingOverride(title, 2);
  /** @type {any} */
  let saved;
  /** @type {string[]} */
  let uploadsDeleted = [];
  await withHeldDriveUpload(`drive-2956-${title}`, async ({ deleted }) => {
    saved = await call('PUT', `/${seriesId}`, /** @type {any} */ ({ body: {
      recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO', confirmed_orphan_count: 1,
    } }));
    uploadsDeleted = deleted;
  }, {
    eachUpload: (n) => {
      // Runde 1 und 2: ein anderes Dokument; Runde 3: gar keins mehr.
      db.prepare('UPDATE calendar_events SET attachment_document_id = ? WHERE id = ?').run(n < 3 ? documentIds[n - 1] : null, seriesId);
    },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(db.prepare('SELECT recurrence_parent_id AS p FROM calendar_events WHERE id = ?').get(childId).p, null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM family_documents WHERE storage_key LIKE ?').get(`drive-2956-${title}%`).n, 0);
  assert.equal(uploadsDeleted.length, 3, 'jede bereitgestellte Kopie wird wieder entfernt');
});

test('PUT /:id - a series that changes during every copy upload answers 409 after three rounds (#2956)', async () => {
  await seriesChangedDuringEveryCopy('rounds-put', 3, (seriesId) => call('PUT', `/${seriesId}`, /** @type {any} */ ({ body: {
    recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO', confirmed_orphan_count: 1,
  } })));
});

test('PUT /:seriesId/occurrences/:recurrenceId/following - the same 409 after three rounds (#2956)', async () => {
  // Zwei Kopien je Runde: die Folgeserie und die verwaiste Freitags-Ausnahme.
  await seriesChangedDuringEveryCopy('rounds-following', 6, (seriesId) => call('PUT', `/${seriesId}/occurrences/2059-01-02/following`, /** @type {any} */ ({ body: {
    recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO', confirmed_orphan_count: 1,
  } })));
});

// DIE QUELLE VERSCHWINDET WAEHREND DER KOPIEN (#2956). Zwei verwaiste
// Ausnahmen brauchen je eine Kopie derselben Quelle (alle Kopie-Anfragen eines
// Speicherns nennen das Dokument der Serie). Waehrend die erste hochlaedt, wird
// das Dokument geloescht; die zweite Anfrage liest seine Zeile erst danach.
// Wie eine verweigerte Kopie: keine Kopie, das Speichern laeuft durch.
test('PUT /:id - a source document deleted during the copy upload leaves the overrides without a copy (#2956)', async () => {
  const { seriesId, childId } = await seriesWithInheritingOverride('PUT-CLONE-GONE');
  const second = await call('PUT', `/${seriesId}/occurrences/2059-01-04`, /** @type {any} */ ({ body: { title: 'Samstag' } }));
  assert.equal(second.status, 200);
  const secondId = Number(second.body.data.id);
  const sourceId = db.prepare('SELECT attachment_document_id AS d FROM calendar_events WHERE id = ?').get(seriesId).d;
  assert.ok(sourceId);
  /** @type {any} */
  let saved;
  /** @type {string[]} */
  let uploadsDeleted = [];
  /** @type {number[]} */
  const seen = [];
  await withHeldDriveUpload('drive-2956-gone-source', async ({ deleted }) => {
    saved = await call('PUT', `/${seriesId}`, /** @type {any} */ ({ body: {
      recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO', confirmed_orphan_count: 2,
    } }));
    uploadsDeleted = deleted;
  }, {
    eachUpload: (n) => {
      seen.push(n);
      if (n === 1) db.prepare('DELETE FROM family_documents WHERE id = ?').run(sourceId);
    },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(seen, [1], 'die zweite Kopie wird gar nicht erst hochgeladen');
  assert.equal(db.prepare('SELECT recurrence_rule AS r FROM calendar_events WHERE id = ?').get(seriesId).r, 'FREQ=WEEKLY;BYDAY=MO');
  for (const id of [childId, secondId]) {
    const row = db.prepare('SELECT recurrence_parent_id AS p, attachment_document_id AS d FROM calendar_events WHERE id = ?').get(id);
    assert.equal(row.p, null, 'die Ausnahme ist abgeloest');
    assert.equal(row.d, null, 'ohne Kopie der geloeschten Quelle');
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM family_documents WHERE storage_key LIKE 'drive-2956-gone-source%'").get().n, 0,
    'kein Dokument fuer eine Kopie');
  assert.deepEqual(uploadsDeleted, ['drive-2956-gone-source'], 'die bereitgestellte Kopie wird wieder entfernt');
});

// DIE QUELLE WIRD WAEHREND DES LESENS GELOESCHT (#2956). Die Dokument-Route
// sperrt das Dokument, loescht erst die Datei (await) und dann die Zeile
// (routes/documents/items.ts, DELETE /:id). Liest die Kopie die Quelle in diesem
// Fenster, schlaegt das Lesen fehl, waehrend die Zeile noch steht. Dasselbe
// Ergebnis wie eine vor dem Lesen geloeschte Quelle: keine Kopie, das
// Speichern laeuft durch. Ein Lesefehler ohne Loeschung bleibt 502.
/** @param {string} title */
async function seriesWithDriveSource(title) {
  const { seriesId, childId } = await seriesWithInheritingOverride(title);
  const sourceId = Number(db.prepare('SELECT attachment_document_id AS d FROM calendar_events WHERE id = ?').get(seriesId).d);
  const sourceKey = `drive-src-${title}`;
  db.prepare("UPDATE family_documents SET storage_provider = 'external', storage_backend = 'google_drive', storage_key = ? WHERE id = ?").run(sourceKey, sourceId);
  return { seriesId, childId, sourceId, sourceKey };
}

test('PUT /:id - a source document deleted while it is read leaves the override without a copy (#2956)', async () => {
  const { seriesId, childId, sourceId, sourceKey } = await seriesWithDriveSource('PUT-CLONE-READ-GONE');
  const { lockDocumentDeletes, unlockDocumentDeletes } = await import('../server/services/document-deletion-lock.js');
  /** @type {any} */
  let saved;
  /** @type {string[]} */
  let uploadsDeleted = [];
  try {
    await withHeldDriveUpload('drive-2956-read-gone', async ({ deleted }) => {
      saved = await call('PUT', `/${seriesId}`, /** @type {any} */ ({ body: {
        recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO', confirmed_orphan_count: 1,
      } }));
      uploadsDeleted = deleted;
    }, {
      eachUpload: () => undefined,
      onGet: (id) => {
        if (id !== sourceKey) return;
        // Wie DELETE /documents/:id: sperren, dann ist die Datei weg.
        lockDocumentDeletes([sourceId]);
        throw new Error('File not found.');
      },
    });
  } finally {
    // Der Rest der Loeschung: die Zeile, dann die Sperre.
    db.prepare('DELETE FROM family_documents WHERE id = ?').run(sourceId);
    unlockDocumentDeletes([sourceId]);
  }
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(db.prepare('SELECT recurrence_rule AS r FROM calendar_events WHERE id = ?').get(seriesId).r, 'FREQ=WEEKLY;BYDAY=MO');
  const child = db.prepare('SELECT recurrence_parent_id AS p, attachment_document_id AS d FROM calendar_events WHERE id = ?').get(childId);
  assert.equal(child.p, null, 'die Ausnahme ist abgeloest');
  assert.equal(child.d, null, 'ohne Kopie der geloeschten Quelle');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM family_documents WHERE storage_key LIKE 'drive-2956-read-gone%'").get().n, 0);
  assert.deepEqual(uploadsDeleted, [], 'nichts hochgeladen, nichts verwaist');
});

test('PUT /:id - a read error of an existing source stays a storage error (#2956)', async () => {
  const { seriesId, childId, sourceKey } = await seriesWithDriveSource('PUT-CLONE-READ-FAIL');
  /** @type {any} */
  let answer;
  await withHeldDriveUpload('drive-2956-read-fail', async () => {
    answer = await call('PUT', `/${seriesId}`, /** @type {any} */ ({ body: {
      recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO', confirmed_orphan_count: 1,
    } }));
  }, {
    eachUpload: () => undefined,
    onGet: (id) => { if (id === sourceKey) throw new Error('Drive is down.'); },
  });
  assert.equal(answer.status, 502, JSON.stringify(answer.body));
  assert.equal(answer.body.storage_code, 'DOCUMENT_STORAGE_READ_FAILED');
  assert.equal(db.prepare('SELECT recurrence_rule AS r FROM calendar_events WHERE id = ?').get(seriesId).r, 'FREQ=DAILY');
  assert.equal(db.prepare('SELECT recurrence_parent_id AS p FROM calendar_events WHERE id = ?').get(childId).p, seriesId);
});

test('PUT .../following - a series that changes once during the copies is saved in the second round (#2956)', async () => {
  const title = 'follow-second-round';
  const { seriesId, childId, documentIds } = await seriesWithInheritingOverride(title, 1);
  const current = db.prepare('SELECT original_name AS n FROM family_documents WHERE id = ?').get(documentIds[0]).n;
  /** @type {any} */
  let saved;
  /** @type {string[]} */
  let uploadsDeleted = [];
  /** @type {number[]} */
  const seen = [];
  await withHeldDriveUpload(`drive-2956-${title}`, async ({ deleted }) => {
    saved = await call('PUT', `/${seriesId}/occurrences/2059-01-02/following`, /** @type {any} */ ({ body: {
      recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO', confirmed_orphan_count: 1,
    } }));
    uploadsDeleted = deleted;
  }, {
    eachUpload: (n) => {
      seen.push(n);
      // Nur waehrend des ersten Uploads: die Serie bekommt ein anderes Dokument.
      if (n === 1) db.prepare('UPDATE calendar_events SET attachment_document_id = ? WHERE id = ?').run(documentIds[0], seriesId);
    },
  });
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.deepEqual(seen, [1, 2, 3, 4], 'zwei Kopien je Runde, zwei Runden');
  const successorId = Number(saved.body.data.id);
  for (const [label, id] of [['Folgeserie', successorId], ['Freitags-Ausnahme', childId]]) {
    const row = db.prepare('SELECT recurrence_parent_id AS p, attachment_document_id AS d FROM calendar_events WHERE id = ?').get(id);
    assert.equal(row.p, null, `${label} ist eigenstaendig`);
    const copy = db.prepare('SELECT original_name AS n, storage_key AS k FROM family_documents WHERE id = ?').get(row.d);
    assert.equal(copy.n, current, `${label} traegt die Kopie des aktuellen Dokuments`);
    assert.ok(String(copy.k).startsWith(`drive-2956-${title}`), `${label}: eine der Kopien`);
  }
  assert.equal(uploadsDeleted.length, 2, 'die zwei Kopien der ersten Runde werden wieder entfernt');
  const kept = db.prepare('SELECT storage_key AS k FROM family_documents WHERE storage_key LIKE ?').all(`drive-2956-${title}%`).map((/** @type {any} */ r) => r.k);
  assert.equal(kept.length, 2);
  assert.deepEqual([...kept, ...uploadsDeleted].sort(), [1, 2, 3, 4].map((n) => (n === 1 ? `drive-2956-${title}` : `drive-2956-${title}-${n}`)).sort(),
    'jede hochgeladene Datei ist entweder Kopie oder entfernt');
});

// DIE SERIE NACH DEM UPLOAD (#2956). Die Vorkommen-Routen luden die Serie
// vor dem Upload und prueften danach Bestandsliste, Anhang und Ziel gegen
// diese alte Zeile (`?? master`). Jetzt laden sie sie nach dem letzten await
// neu: geloescht oder unsichtbar ist dieselbe 404 wie vor dem Upload, und ein
// inzwischen gesetztes Sync-Ziel weist den lokalen Kalender ab wie ohne Upload.
const SERIES_GONE = { error: 'Calendar series not found.', code: 404, reason: 'calendar_series_not_found' };

/**
 * @param {string} key
 * @param {() => Promise<any>} send - startet die Anfrage mit Upload
 * @param {() => Promise<void>} meanwhile - laeuft, waehrend der Upload haelt
 */
async function duringUpload(key, send, meanwhile) {
  /** @type {any} */
  let answer;
  /** @type {string[]} */
  let uploadsDeleted = [];
  await withHeldDriveUpload(key, async ({ started, release, deleted }) => {
    const first = send();
    await started;
    await meanwhile();
    release();
    answer = await first;
    uploadsDeleted = deleted;
  });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM family_documents WHERE storage_key LIKE ?').get(`${key}%`).n, 0,
    'kein Dokument fuer den verworfenen Anhang');
  assert.deepEqual(uploadsDeleted, [key], 'der hochgeladene Anhang wird wieder entfernt');
  return answer;
}

const uploadBody = (/** @type {string} */ name) => ({
  attachment_data: `data:text/plain;base64,${Buffer.from(name).toString('base64')}`,
  attachment_name: `${name}.txt`,
});

test('PUT /:seriesId/occurrences/:recurrenceId - a series deleted during the upload answers 404 (#2956)', async () => {
  const seriesId = insertEvent({ title: 'OCC-UPLOAD-GONE', start_datetime: '2059-03-01T09:00', recurrence_rule: 'FREQ=DAILY' });
  const answer = await duringUpload('drive-2956-occ-gone',
    () => call('PUT', `/${seriesId}/occurrences/2059-03-03`, /** @type {any} */ ({ body: { title: 'Ausnahme', ...uploadBody('occ-gone') } })),
    async () => { assert.equal((await call('DELETE', `/${seriesId}`)).status, 204); });
  assert.equal(answer.status, 404, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, SERIES_GONE);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE recurrence_parent_id = ?').get(seriesId).n, 0,
    'keine Ausnahme-Zeile');
});

test('PUT /:seriesId/occurrences/:recurrenceId - a series made private during the upload answers 404 (#2956)', async () => {
  const seriesId = insertEvent({
    title: 'OCC-UPLOAD-PRIVATE', start_datetime: '2059-03-01T09:00', recurrence_rule: 'FREQ=DAILY',
    created_by: TOM.id, visibility: 'all',
  });
  // Gegenprobe: Maria darf hier ohne Wettlauf ein Vorkommen aendern.
  assert.equal((await call('PUT', `/${seriesId}/occurrences/2059-03-02`, /** @type {any} */ ({ actor: MARIA, body: { title: 'vorher' } }))).status, 200);
  const answer = await duringUpload('drive-2956-occ-private',
    () => call('PUT', `/${seriesId}/occurrences/2059-03-03`, /** @type {any} */ ({ actor: MARIA, body: { title: 'Maria', ...uploadBody('occ-private') } })),
    async () => {
      assert.equal((await call('PUT', `/${seriesId}`, /** @type {any} */ ({ actor: TOM, body: { visibility: 'private' } }))).status, 200);
    });
  assert.equal(answer.status, 404, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, SERIES_GONE);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM calendar_events WHERE recurrence_parent_id = ? AND recurrence_id LIKE '2059-03-03%'").get(seriesId).n, 0,
    'keine Ausnahme-Zeile fuer den 3.');
});

// Der Dateiname, unter dem der Anhang eines Vorkommens in den Speicher geht,
// ist der mitgeschickte - an der Einzel- wie an der Folge-Route.
test('PUT .../occurrences - the attachment goes to storage under its sent name', async () => {
  const seriesId = insertEvent({ title: 'OCC-UPLOAD-NAME', start_datetime: '2059-04-01T09:00', recurrence_rule: 'FREQ=DAILY' });
  await withHeldDriveUpload('drive-occ-name', async ({ names }) => {
    const only = await call('PUT', `/${seriesId}/occurrences/2059-04-02`, /** @type {any} */ ({ body: { ...uploadBody('Befund-Einzeln') } }));
    assert.equal(only.status, 200, JSON.stringify(only.body));
    const following = await call('PUT', `/${seriesId}/occurrences/2059-04-04/following`, /** @type {any} */ ({ body: { ...uploadBody('Befund-Folge') } }));
    assert.equal(following.status, 201, JSON.stringify(following.body));
    assert.equal(names.length, 2, JSON.stringify(names));
    assert.ok(names[0].endsWith('-Befund-Einzeln.txt'), `Einzel-Route: ${names[0]}`);
    assert.ok(names[1].endsWith('-Befund-Folge.txt'), `Folge-Route: ${names[1]}`);
  }, { eachUpload: () => undefined });
});

// Jedes mitgeschickte Feld geht an die Folgeserie, auch die Farbe und ihr Leeren.
test('PUT .../following - the successor series takes the sent color', async () => {
  const seriesId = insertEvent({ title: 'FOLLOW-COLOR', start_datetime: '2059-06-01T09:00', recurrence_rule: 'FREQ=DAILY', color: '#111111' });
  const res = await call('PUT', `/${seriesId}/occurrences/2059-06-04/following`, /** @type {any} */ ({ body: { color: '#22AA33' } }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const successor = res.body.data.id;
  assert.notEqual(successor, seriesId);
  assert.equal(db.prepare('SELECT color FROM calendar_events WHERE id = ?').get(successor).color, '#22AA33', 'die Folgeserie traegt die neue Farbe');
  assert.equal(db.prepare('SELECT color FROM calendar_events WHERE id = ?').get(seriesId).color, '#111111', 'die alte Serie behaelt ihre');
  const cleared = await call('PUT', `/${successor}/occurrences/2059-06-06/following`, /** @type {any} */ ({ body: { color: null } }));
  assert.equal(cleared.status, 201, JSON.stringify(cleared.body));
  assert.equal(db.prepare('SELECT color FROM calendar_events WHERE id = ?').get(cleared.body.data.id).color, null, 'null leert die Farbe');
});

// Ein gesperrter Anhang (#1358) wird an beiden Vorkommens-Routen VOR dem
// Hochladen abgelehnt: die Absage nach dem Upload faengt denselben Fall, aber
// erst, nachdem die neue Datei schon im Speicher lag.
test('PUT .../occurrences - a locked attachment is refused before anything is uploaded (#1358)', async () => {
  const created = await call('POST', '/', /** @type {any} */ ({ actor: MARIA, body: {
    title: 'OCC-LOCK-EARLY', start_datetime: '2059-05-01T09:00:00', recurrence_rule: 'FREQ=DAILY;COUNT=5',
    ...uploadBody('lock-early-alt'),
  } }));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const seriesId = created.body.data.id;
  db.prepare("UPDATE family_documents SET visibility = 'private', created_by = ? WHERE id = ?")
    .run(ADMIN.id, created.body.data.attachment_document_id);
  await withHeldDriveUpload('drive-occ-lock-early', async ({ names }) => {
    for (const route of [`/${seriesId}/occurrences/2059-05-02`, `/${seriesId}/occurrences/2059-05-03/following`]) {
      const answer = await call('PUT', route, /** @type {any} */ ({ actor: MARIA, body: { ...uploadBody('lock-early-neu') } }));
      assert.deepEqual([answer.status, answer.body?.reason], [403, 'ATTACHMENT_CHANGE_REFUSED'], `${route}: ${JSON.stringify(answer.body)}`);
    }
    assert.deepEqual(names, [], 'nichts hochgeladen');
  }, { eachUpload: () => undefined });
});

test('PUT .../following - a series deleted during the upload answers 404 (#2956)', async () => {
  const seriesId = insertEvent({ title: 'FOLLOW-UPLOAD-GONE', start_datetime: '2059-03-01T09:00', recurrence_rule: 'FREQ=DAILY' });
  const before = db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
  const answer = await duringUpload('drive-2956-follow-gone',
    () => call('PUT', `/${seriesId}/occurrences/2059-03-05/following`, /** @type {any} */ ({ body: { title: 'Folge', ...uploadBody('follow-gone') } })),
    async () => { assert.equal((await call('DELETE', `/${seriesId}`)).status, 204); });
  assert.equal(answer.status, 404, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, SERIES_GONE);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n, before - 1, 'keine Folgeserie');
});

test('PUT .../following - a series made private during the upload answers 404 (#2956)', async () => {
  const seriesId = insertEvent({
    title: 'FOLLOW-UPLOAD-PRIVATE', start_datetime: '2059-03-01T09:00', recurrence_rule: 'FREQ=DAILY',
    created_by: TOM.id, visibility: 'all',
  });
  const before = db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
  const answer = await duringUpload('drive-2956-follow-private',
    () => call('PUT', `/${seriesId}/occurrences/2059-03-05/following`, /** @type {any} */ ({ actor: MARIA, body: { title: 'Maria', ...uploadBody('follow-private') } })),
    async () => {
      assert.equal((await call('PUT', `/${seriesId}`, /** @type {any} */ ({ actor: TOM, body: { visibility: 'private' } }))).status, 200);
    });
  assert.equal(answer.status, 404, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, SERIES_GONE);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n, before, 'keine Folgeserie');
  assert.equal(db.prepare('SELECT recurrence_rule AS r FROM calendar_events WHERE id = ?').get(seriesId).r, 'FREQ=DAILY');
});

test('PUT .../following - a sync target set during the upload refuses the local calendar (#2956)', async () => {
  offerGoogle('family@group.calendar.google.com');
  const kalender = Number(db.prepare("INSERT INTO local_calendars (name) VALUES ('2956 Folge')").run().lastInsertRowid);
  const seriesId = insertEvent({ title: 'FOLLOW-UPLOAD-TARGET', start_datetime: '2059-03-01T09:00', recurrence_rule: 'FREQ=DAILY' });
  const before = db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
  const answer = await duringUpload('drive-2956-follow-target',
    () => call('PUT', `/${seriesId}/occurrences/2059-03-05/following`, /** @type {any} */ ({ body: { local_calendar_id: kalender, ...uploadBody('follow-target') } })),
    async () => {
      assert.equal((await call('PUT', `/${seriesId}`, /** @type {any} */ ({ body: { target_google_calendar_id: 'family@group.calendar.google.com' } }))).status, 200);
    });
  const direct = await call('PUT', `/${seriesId}/occurrences/2059-03-05/following`, /** @type {any} */ ({ body: { local_calendar_id: kalender } }));
  assert.equal(direct.status, 400);
  assert.equal(answer.status, 400, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, direct.body, 'dieselbe Absage wie ohne Upload');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n, before, 'keine Folgeserie');
});

test('POST / - a person removed during the upload is refused like without it (#2956)', async () => {
  const userId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('weg2956', 'Weg', 'x', 'member')").run().lastInsertRowid);
  const before = db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
  const answer = await duringUpload('drive-2956-post-person',
    () => call('POST', '/', /** @type {any} */ ({ body: {
      title: 'POST-UPLOAD-PERSON', start_datetime: '2059-04-01T09:00', assigned_to: [userId], ...uploadBody('post-person'),
    } })),
    async () => { db.prepare('DELETE FROM users WHERE id = ?').run(userId); });
  const direct = await call('POST', '/', /** @type {any} */ ({ body: {
    title: 'POST-UPLOAD-PERSON', start_datetime: '2059-04-01T09:00', assigned_to: [userId],
  } }));
  assert.equal(direct.status, 400);
  assert.equal(answer.status, 400, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, direct.body, 'dieselbe Absage wie ohne Upload');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n, before, 'kein Termin');
});

// KEIN MITGLIED MEHR WAEHREND DES UPLOADS (#2956, #1207). Die Person bleibt als
// Zeile stehen, faellt aber aus dem Haushalt: entfernt ueber removeUser(), den
// Weg der Personenverwaltung - mit einer Spur (eigener Termin) wird sie
// deaktiviert statt geloescht. Die Bestandspruefung `validateOccurrenceAssignments`
// sieht das nicht (die Zeile gibt es noch), nur die Mitgliederpruefung.
async function memberToRetire(/** @type {string} */ name) {
  const userId = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', 'member')").run(name, name).lastInsertRowid);
  insertEvent({ title: `${name}-Spur`, created_by: userId });
  return userId;
}
async function retire(/** @type {number} */ userId) {
  const { removeUser } = await import('../server/services/user-removal.js');
  assert.equal(removeUser(db, userId).outcome, 'deactivated');
}
const notMember = (/** @type {number} */ userId) => ({
  error: `Only household members can be chosen here - user ${userId} is not a household member.`,
  code: 400,
});

test('POST / - a person who stops being a member during the upload is refused like without it (#2956)', async () => {
  const userId = await memberToRetire('ehemals2956post');
  const before = db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
  const body = { title: 'POST-UPLOAD-MEMBER', start_datetime: '2059-04-03T09:00', assigned_to: [userId] };
  const answer = await duringUpload('drive-2956-post-member',
    () => call('POST', '/', /** @type {any} */ ({ body: { ...body, ...uploadBody('post-member') } })),
    () => retire(userId));
  const direct = await call('POST', '/', /** @type {any} */ ({ body }));
  assert.deepEqual(direct.body, notMember(userId));
  assert.equal(answer.status, 400, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, direct.body, 'dieselbe Absage wie ohne Upload');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n, before, 'kein Termin');
});

test('PUT /:seriesId/occurrences/:recurrenceId - a person who stops being a member during the upload is refused (#2956)', async () => {
  const userId = await memberToRetire('ehemals2956occ');
  const seriesId = insertEvent({ title: 'OCC-UPLOAD-MEMBER', start_datetime: '2059-03-01T09:00', recurrence_rule: 'FREQ=DAILY' });
  const answer = await duringUpload('drive-2956-occ-member',
    () => call('PUT', `/${seriesId}/occurrences/2059-03-03`, /** @type {any} */ ({ body: { assigned_to: [userId], ...uploadBody('occ-member') } })),
    () => retire(userId));
  assert.equal(answer.status, 400, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, notMember(userId));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE recurrence_parent_id = ?').get(seriesId).n, 0,
    'keine Ausnahme-Zeile');
});

test('PUT .../following - a person who stops being a member during the upload is refused (#2956)', async () => {
  const userId = await memberToRetire('ehemals2956follow');
  const seriesId = insertEvent({ title: 'FOLLOW-UPLOAD-MEMBER', start_datetime: '2059-03-01T09:00', recurrence_rule: 'FREQ=DAILY' });
  const before = db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
  const answer = await duringUpload('drive-2956-follow-member',
    () => call('PUT', `/${seriesId}/occurrences/2059-03-05/following`, /** @type {any} */ ({ body: { assigned_to: [userId], ...uploadBody('follow-member') } })),
    () => retire(userId));
  assert.equal(answer.status, 400, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, notMember(userId));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n, before, 'keine Folgeserie');
  assert.equal(db.prepare('SELECT recurrence_rule AS r FROM calendar_events WHERE id = ?').get(seriesId).r, 'FREQ=DAILY');
});

// DAS DOKUMENTE-RECHT GILT AM SCHREIBEN (#2947). Am Eingang fragt
// `refuseUploadWithoutDocumentsWrite`; waehrend des Uploads (await) nimmt der
// Test Maria das Schreibrecht an Dokumenten in der Datenbank (`access_permissions`).
// Danach entsteht kein Anhang und kein Termin bzw. keine Aenderung, der Upload
// wird entfernt, und die Antwort ist die Absage des Eingangs.
/** `call` mit den Optionen dieser Faelle (Rumpf, Akteur mit Modulrechten). */
const callAs = /** @type {(method: string, route: string, options: any) => Promise<any>} */ (call);
const UPLOAD_REFUSED = { error: 'Attaching a file needs write access to documents.', code: 403, reason: 'ATTACHMENT_UPLOAD_REFUSED' };
const revokeDocumentsWrite = () => db.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
  VALUES ('user', ?, 'module', 'documents', 'read')`).run(String(MARIA.id));
const restoreDocumentsWrite = () => db.prepare(`DELETE FROM access_permissions
  WHERE subject_type = 'user' AND subject_id = ? AND resource_type = 'module' AND resource_key = 'documents'`).run(String(MARIA.id));

for (const [label, request] of /** @type {const} */ ([
  ['POST /', () => ({ method: 'POST', route: '/', body: { title: 'RIGHT-2947-POST', start_datetime: '2059-05-01T09:00' } })],
  ['PUT /:id', () => {
    const id = insertEvent({ title: 'RIGHT-2947-PUT', start_datetime: '2059-05-02T09:00', created_by: MARIA.id });
    return { method: 'PUT', route: `/${id}`, body: { description: 'mit Anhang' } };
  }],
  ['PUT occurrence', () => {
    const id = insertEvent({ title: 'RIGHT-2947-OCC', start_datetime: '2059-05-03T09:00', created_by: MARIA.id, recurrence_rule: 'FREQ=DAILY' });
    return { method: 'PUT', route: `/${id}/occurrences/2059-05-04`, body: { title: 'Ausnahme' } };
  }],
  ['PUT following', () => {
    const id = insertEvent({ title: 'RIGHT-2947-FOL', start_datetime: '2059-05-05T09:00', created_by: MARIA.id, recurrence_rule: 'FREQ=DAILY' });
    return { method: 'PUT', route: `/${id}/occurrences/2059-05-07/following`, body: { title: 'Nachfolger' } };
  }],
])) {
  test(`${label} - documents write taken during the upload: the entry refusal, no attachment, upload removed (#2947)`, async () => {
    const { method, route, body } = request();
    const key = `drive-2947-${label.replace(/\W+/g, '-')}`;
    const eventsBefore = db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
    const titleRow = route === '/' ? null : db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(Number(route.split('/')[1]));
    /** @type {any} */
    let answer;
    try {
      answer = await duringUpload(key,
        () => callAs(method, route, /** @type {any} */ ({ actor: MARIA, body: { ...body, ...uploadBody(key) } })),
        async () => { revokeDocumentsWrite(); });
    } finally {
      restoreDocumentsWrite();
    }
    const direct = await callAs(method, route, /** @type {any} */ ({
      actor: { ...MARIA, moduleAccess: { documents: 'read' } }, body: { ...body, ...uploadBody(key) },
    }));
    assert.deepEqual([direct.status, direct.body], [403, UPLOAD_REFUSED], 'die Absage am Eingang');
    assert.deepEqual([answer.status, answer.body], [403, UPLOAD_REFUSED], 'dieselbe Absage nach dem Upload');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n, eventsBefore, 'kein neuer Termin');
    if (titleRow) {
      assert.deepEqual(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(titleRow.id), titleRow, 'der Termin bleibt, wie er war');
    }
  });
}

test('PUT following - documents write taken while the attachment copy uploads: no copy, the copy is removed (#2947)', async () => {
  // Der Split kopiert den Anhang der Serie fuer den Nachfolger (Upload der
  // Kopie, await). Waehrenddessen verliert Maria das Dokumente-Schreibrecht:
  // die Kopie gilt dann als verweigert, wie mit `documents: none` am Eingang.
  const dataUrl = `data:text/plain;base64,${Buffer.from('kopie').toString('base64')}`;
  const series = await callAs('POST', '/', { actor: MARIA, body: {
    title: 'RIGHT-2947-CLONE', start_datetime: '2059-06-01T09:00:00', recurrence_rule: 'FREQ=DAILY;COUNT=5',
    attachment_data: dataUrl, attachment_name: 'k.txt',
  } });
  assert.equal(series.status, 201, JSON.stringify(series.body));
  const documentsBefore = db.prepare('SELECT COUNT(*) AS n FROM family_documents').get().n;
  /** @type {any} */
  let split;
  try {
    split = await duringUpload('drive-2947-clone',
      () => callAs('PUT', `/${series.body.data.id}/occurrences/2059-06-03/following`, { actor: MARIA, body: { title: 'Nachfolger' } }),
      async () => { revokeDocumentsWrite(); });
  } finally {
    restoreDocumentsWrite();
  }
  assert.equal(split.status, 201, JSON.stringify(split.body));
  assert.equal(split.body.data.attachment_document_id, null, 'der Nachfolger hat keinen Anhang');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM family_documents').get().n, documentsBefore, 'keine Dokumentkopie');
});

test('PUT /:id - an admin demoted while a detach copy uploads no longer aligns a foreign document (#2947)', async () => {
  // Abgleichen darf nur, wer das Dokument verwaltet - die Besitzerin oder ein
  // Admin. Das Abloesen einer Ausnahme kopiert den Anhang (await); waehrend
  // dessen verliert der Admin die Rolle. Danach bleibt das Dokument, wie die
  // Besitzerin es gesetzt hat (Tom behaelt seine Freigabe).
  const dataUrl = `data:text/plain;base64,${Buffer.from('abgleich').toString('base64')}`;
  const access = (/** @type {number} */ id) => db.prepare('SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id')
    .all(id).map((/** @type {any} */ r) => r.user_id);
  const series = await callAs('POST', '/', { actor: MARIA, body: {
    title: 'RIGHT-2947-WIDEN', start_datetime: '2059-07-01T09:00:00', recurrence_rule: 'FREQ=DAILY;COUNT=5',
    visibility: 'assignees', assigned_to: [MARIA.id, ADMIN.id], attachment_data: dataUrl, attachment_name: 'w.txt',
  } });
  assert.equal(series.status, 201, JSON.stringify(series.body));
  const seriesId = series.body.data.id;
  const docId = series.body.data.attachment_document_id;
  db.prepare('INSERT INTO family_document_access (document_id, user_id) VALUES (?, ?)').run(docId, TOM.id);
  const owned = access(docId);
  assert.ok(owned.includes(TOM.id));
  const override = await callAs('PUT', `/${seriesId}/occurrences/2059-07-03`, { actor: MARIA, body: { title: 'Ausnahme' } });
  assert.equal(override.status, 200, JSON.stringify(override.body));
  // Der Admin nimmt sich aus den Zugewiesenen: ein Verwalter gliche die
  // Freigaben des Dokuments darauf ab.
  const rule = { recurrence_rule: 'FREQ=WEEKLY;COUNT=3', visibility: 'assignees', assigned_to: [MARIA.id] };
  const conflict = await callAs('PUT', `/${seriesId}`, { actor: ADMIN, body: rule });
  assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
  /** @type {any} */
  let detached;
  try {
    await withHeldDriveUpload('drive-2947-widen', async ({ started, release }) => {
      const pending = callAs('PUT', `/${seriesId}`, {
        actor: ADMIN, body: { ...rule, confirmed_orphan_count: conflict.body.orphaned_override_count },
      });
      await started;
      db.prepare("UPDATE users SET role = 'member' WHERE id = ?").run(ADMIN.id);
      release();
      detached = await pending;
    });
  } finally {
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(ADMIN.id);
  }
  assert.equal(detached.status, 200, JSON.stringify(detached.body));
  assert.deepEqual(access(docId), owned, 'kein Abgleich ohne Verwaltungsrecht: Tom behaelt die Freigabe');
});

// DAS BEARBEITUNGSRECHT UND DAS MODUL-GATE GELTEN AM SCHREIBEN (#2947). Am
// Eingang fragt die Route `calendar_edit_others` (bzw. die Admin-Rolle) und das
// Modul-Gate; waehrend des Uploads nimmt der Test das Recht in der Datenbank.
// Danach dieselbe 403 wie am Eingang, nichts geschrieben, Upload entfernt.
const NOT_OWNER = { error: 'You can only change entries you created.', code: 403, reason: 'not_owner' };
const MODULE_READ_ONLY = { error: 'You have read-only access to this module.', code: 403, reason: 'module_read_only' };
/** @param {number} userId @param {string} type @param {string} key @param {string} access */
const grant = (userId, type, key, access) => db.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
  VALUES ('user', ?, ?, ?, ?)`).run(String(userId), type, key, access);
/** @param {number} userId */
const ungrant = (userId) => db.prepare("DELETE FROM access_permissions WHERE subject_type = 'user' AND subject_id = ?").run(String(userId));

test('PUT /:id - an admin demoted during the upload, without calendar_edit_others, gets not_owner (#2947)', async () => {
  const id = insertEvent({ title: 'EDIT-2947-PUT', start_datetime: '2059-08-01T09:00', created_by: MARIA.id });
  const before = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id);
  /** @type {any} */
  let answer;
  try {
    answer = await duringUpload('drive-2947-edit-put',
      () => callAs('PUT', `/${id}`, { actor: ADMIN, body: { description: 'vom Admin', ...uploadBody('drive-2947-edit-put') } }),
      async () => {
        db.prepare("UPDATE users SET role = 'member' WHERE id = ?").run(ADMIN.id);
        grant(ADMIN.id, 'capability', 'calendar_edit_others', 'none');
      });
  } finally {
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(ADMIN.id);
    ungrant(ADMIN.id);
  }
  assert.deepEqual([answer.status, answer.body], [403, NOT_OWNER]);
  assert.deepEqual(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id), before, 'der Termin bleibt, wie er war');
});

for (const [label, request] of /** @type {const} */ ([
  ['PUT occurrence', (/** @type {number} */ id) => ({ route: `/${id}/occurrences/2059-08-04`, body: { title: 'Ausnahme' } })],
  ['PUT following', (/** @type {number} */ id) => ({ route: `/${id}/occurrences/2059-08-05/following`, body: { title: 'Nachfolger' } })],
])) {
  test(`${label} - calendar_edit_others taken during the upload: not_owner, nothing written, upload removed (#2947)`, async () => {
    const id = insertEvent({ title: `EDIT-2947-${label}`, start_datetime: '2059-08-03T09:00', created_by: ADMIN.id, recurrence_rule: 'FREQ=DAILY' });
    const eventsBefore = db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
    const { route, body } = request(id);
    const key = `drive-2947-edit-${label.replace(/\W+/g, '-')}`;
    /** @type {any} */
    let answer;
    try {
      answer = await duringUpload(key,
        () => callAs('PUT', route, { actor: MARIA, body: { ...body, ...uploadBody(key) } }),
        async () => { grant(MARIA.id, 'capability', 'calendar_edit_others', 'none'); });
    } finally {
      ungrant(MARIA.id);
    }
    assert.deepEqual([answer.status, answer.body], [403, NOT_OWNER]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n, eventsBefore, 'keine Ausnahme, keine Folgeserie');
  });
}

for (const [label, request] of /** @type {const} */ ([
  ['POST /', () => ({ method: 'POST', route: '/', body: { title: 'GATE-2947-POST', start_datetime: '2059-08-10T09:00' } })],
  ['PUT /:id', () => {
    const id = insertEvent({ title: 'GATE-2947-PUT', start_datetime: '2059-08-11T09:00', created_by: MARIA.id });
    return { method: 'PUT', route: `/${id}`, body: { description: 'mit Anhang' } };
  }],
])) {
  test(`${label} - calendar write taken during the upload: the module gate refusal, nothing written (#2947)`, async () => {
    const { method, route, body } = request();
    const key = `drive-2947-gate-${label.replace(/\W+/g, '-')}`;
    const eventsBefore = db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
    /** @type {any} */
    let answer;
    try {
      answer = await duringUpload(key,
        () => callAs(method, route, { actor: MARIA, body: { ...body, ...uploadBody(key) } }),
        async () => { grant(MARIA.id, 'module', 'calendar', 'read'); });
    } finally {
      ungrant(MARIA.id);
    }
    assert.deepEqual([answer.status, answer.body], [403, MODULE_READ_ONLY]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n, eventsBefore, 'kein neuer Termin');
    if (method === 'PUT') {
      assert.equal(db.prepare('SELECT description FROM calendar_events WHERE id = ?').get(Number(route.slice(1))).description, null);
    }
  });
}

test('PUT /:id - documents read taken during the upload of a replacement: the attachment refusal, nothing written (#2947)', async () => {
  // Ersetzen verlangt, dass man den gespeicherten Anhang sieht (Dokumente
  // lesen, #1358). Waehrend des Uploads verliert Maria das Modul ganz.
  const created = await callAs('POST', '/', { actor: MARIA, body: {
    title: 'LOCK-2947', start_datetime: '2059-08-20T09:00', ...uploadBody('lock-2947-old'),
  } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  const before = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id);
  /** @type {any} */
  let answer;
  try {
    answer = await duringUpload('drive-2947-lock',
      () => callAs('PUT', `/${id}`, { actor: MARIA, body: { ...uploadBody('drive-2947-lock') } }),
      async () => { grant(MARIA.id, 'module', 'documents', 'none'); });
  } finally {
    ungrant(MARIA.id);
  }
  assert.deepEqual([answer.status, answer.body?.reason], [403, 'ATTACHMENT_CHANGE_REFUSED'], JSON.stringify(answer.body));
  assert.deepEqual(db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id), before, 'der Termin bleibt, wie er war');
});

// DAS KONTO WIRD WAEHREND DES UPLOADS DEAKTIVIERT (#2947): die 401, die
// requireAuth am Eingang jetzt gaebe - die App meldet ab -, nichts geschrieben,
// Upload entfernt.
for (const [label, request] of /** @type {const} */ ([
  ['POST /', () => ({ method: 'POST', route: '/', body: { title: 'GONE-2947-POST', start_datetime: '2059-09-01T09:00' } })],
  ['PUT /:id', () => {
    const id = insertEvent({ title: 'GONE-2947-PUT', start_datetime: '2059-09-02T09:00', created_by: MARIA.id });
    return { method: 'PUT', route: `/${id}`, body: { description: 'mit Anhang' } };
  }],
])) {
  test(`${label} - the account deactivated during the upload gets the 401 of requireAuth, nothing written (#2947)`, async () => {
    const { method, route, body } = request();
    const key = `drive-2947-gone-${label.replace(/\W+/g, '-')}`;
    const eventsBefore = db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
    /** @type {any} */
    let answer;
    try {
      answer = await duringUpload(key,
        () => callAs(method, route, { actor: MARIA, body: { ...body, ...uploadBody(key) } }),
        async () => { db.prepare("UPDATE users SET deactivated_at = '2059-01-01T00:00:00Z' WHERE id = ?").run(MARIA.id); });
    } finally {
      db.prepare('UPDATE users SET deactivated_at = NULL WHERE id = ?').run(MARIA.id);
    }
    assert.deepEqual([answer.status, answer.body], [401, { error: 'Not authenticated.', code: 401 }]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n, eventsBefore, 'kein neuer Termin');
    if (method === 'PUT') {
      assert.equal(db.prepare('SELECT description FROM calendar_events WHERE id = ?').get(Number(route.slice(1))).description, null);
    }
  });
}

test('POST / - a CalDAV target switched off during the upload is refused like without it (#2956)', async () => {
  caldavTargetAccount7();
  const target = { target_caldav_account_id: 7, target_caldav_calendar_url: 'https://dav.test/cal/' };
  const before = db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
  /** @type {any} */
  let answer;
  /** @type {any} */
  let direct;
  try {
    answer = await duringUpload('drive-2956-post-target',
      () => call('POST', '/', /** @type {any} */ ({ body: {
        title: 'POST-UPLOAD-TARGET', start_datetime: '2059-04-02T09:00', ...target, ...uploadBody('post-target'),
      } })),
      async () => {
        db.prepare("UPDATE caldav_calendar_selection SET enabled = 0 WHERE account_id = 7 AND calendar_url = 'https://dav.test/cal/'").run();
      });
    direct = await call('POST', '/', /** @type {any} */ ({ body: {
      title: 'POST-UPLOAD-TARGET', start_datetime: '2059-04-02T09:00', ...target,
    } }));
  } finally {
    db.prepare("UPDATE caldav_calendar_selection SET enabled = 1 WHERE account_id = 7 AND calendar_url = 'https://dav.test/cal/'").run();
  }
  assert.equal(direct.status, 400);
  assert.equal(answer.status, 400, JSON.stringify(answer.body));
  assert.deepEqual(answer.body, direct.body, 'dieselbe Absage wie ohne Upload');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n, before, 'kein Termin');
});

test('PUT /:id - a refusal after the upload answers from what the check read (#2956)', async () => {
  const seriesId = insertEvent({ title: 'PUT-REFUSAL-SERIES', start_datetime: '2059-02-01T09:00', recurrence_rule: 'FREQ=DAILY' });
  const id = insertEvent({ title: 'PUT-REFUSAL-EVENT', start_datetime: '2059-02-03T09:00' });
  const dataUrl = `data:text/plain;base64,${Buffer.from('absage').toString('base64')}`;
  /** @type {any} */
  let refused;
  /** @type {string[]} */
  let uploadsDeleted = [];
  await withHeldDriveUpload('drive-2956-refusal', async ({ started, release, deleted, deleteStarted, releaseDeletes }) => {
    const first = call('PUT', `/${id}`, /** @type {any} */ ({ body: {
      description: 'mit Anhang', attachment_data: dataUrl, attachment_name: 'absage.txt',
    } }));
    await started;
    // Waehrend des Uploads wird der Termin ein verknuepftes Vorkommen der Serie
    // (keine Route macht das; es ist der Stand, den die Pruefung beim Schreiben sieht).
    db.prepare("UPDATE calendar_events SET recurrence_parent_id = ?, recurrence_id = '2059-02-03', overridden_fields = '[\"title\"]' WHERE id = ?")
      .run(seriesId, id);
    release();
    await deleteStarted;
    // Waehrend des Aufraeumens verschwindet die Serie.
    db.prepare('UPDATE calendar_events SET recurrence_parent_id = NULL WHERE id = ?').run(id);
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(seriesId);
    releaseDeletes();
    refused = await first;
    uploadsDeleted = deleted;
  }, { holdDeletes: true });
  assert.equal(refused.status, 400, JSON.stringify(refused.body));
  assert.deepEqual(refused.body, {
    error: 'Use the occurrence endpoint to change a linked recurring occurrence.',
    code: 400,
    reason: 'calendar_occurrence_route_required',
  });
  assert.equal(db.prepare('SELECT description AS d FROM calendar_events WHERE id = ?').get(id).d, null);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM family_documents WHERE storage_key LIKE 'drive-2956-refusal%'").get().n, 0,
    'kein Dokument fuer den verworfenen Anhang');
  assert.deepEqual(uploadsDeleted, ['drive-2956-refusal'], 'der hochgeladene Anhang wird wieder entfernt');
});

test('PUT /:id — Sichtbarkeit, Serie und Zuweisungen aktualisieren', async () => {
  const id = insertEvent({ title: 'PUT-FULL', start_datetime: '2041-03-01T09:00' });
  const res = await call('PUT', `/${id}`, { body: {
    visibility: 'private', recurrence_rule: 'FREQ=DAILY;COUNT=2', assigned_to: [2],
  } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.visibility, 'private');
  assert.equal(res.body.data.recurrence_rule, 'FREQ=DAILY;COUNT=2');
  assert.equal(res.body.data.assigned_to, 2);
});

test('PUT /:id — nicht mitgeschickte Sync-Ziele bleiben erhalten (COALESCE)', async () => {
  const id = insertEvent({ title: 'PUT-CALDAV', start_datetime: '2041-04-01T09:00' });
  db.prepare("UPDATE calendar_events SET target_caldav_account_id=9, target_caldav_calendar_url='https://dav.test/keep/' WHERE id=?").run(id);
  const res = await call('PUT', `/${id}`, { body: { title: 'Umbenannt' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.target_caldav_account_id, 9, 'CalDAV-Ziel bleibt');
  assert.equal(res.body.data.target_caldav_calendar_url, 'https://dav.test/keep/');
});

test('PUT /:id — externes Event wird als user_modified markiert', async () => {
  const id = insertEvent({ title: 'PUT-EXT', start_datetime: '2041-05-01T09:00', external_source: 'google', user_modified: 0 });
  const res = await call('PUT', `/${id}`, { body: { title: 'Lokal geändert' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.user_modified, 1, 'Bearbeitung eines externen Events setzt user_modified');
});

// ── Mehrzeiliger Ort eines gespiegelten Termins (#2202) ────────────────────────
//
// Apple legt einen ueber die Ortssuche gewaehlten Ort mehrzeilig ab ("Name\n
// Strasse\nOrt"). Das Ortsfeld im Formular ist ein <input type="text">, und das
// entfernt beim Setzen des Werts jeden Zeilenumbruch (HTML-Wertbereinigung).
// Das Formular schickt `location` bei jedem Speichern mit - eine reine
// Zuweisung kam deshalb als geaenderter Ort an, ging als PUT nach iCloud, und
// iOS zeigte danach nur noch Text statt des verknuepften Orts.
//
// Ohne `external_object_url` und ohne Kalenderauswahl fasst der Sofortversuch
// nichts an: der Test misst die Vormerkung, kein Netz.
function seedMultilineLocationEvent(title) {
  const accountId = Number(db.prepare(`
    INSERT INTO caldav_accounts (name, caldav_url, username, password) VALUES (?, ?, 'u', 'p')
  `).run(title, `https://dav.example/${title}/`).lastInsertRowid);
  const id = Number(db.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, created_by, external_source, external_calendar_id,
       caldav_account_id, location, recurrence_rule)
    VALUES (?, '2041-06-03T09:00', '2041-06-03T10:00', ?, 'caldav', ?, ?, ?, 'FREQ=WEEKLY')
  `).run(title, ADMIN.id, `${title}@icloud`, accountId, 'Apple Park\nOne Apple Park Way\nCupertino CA 95014').lastInsertRowid);
  const cleanup = () => {
    db.prepare('DELETE FROM event_assignments WHERE event_id = ?').run(id);
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
    db.prepare('DELETE FROM caldav_accounts WHERE id = ?').run(accountId);
  };
  return { id, cleanup };
}

/** Was <input type="text"> aus dem Wert macht, plus das `.trim()` des Formulars. */
const asSingleLineInput = (value) => value.replace(/[\r\n]/g, '').trim();

test('PUT /:id - eine reine Zuweisung laesst den mehrzeiligen Ort eines gespiegelten Termins stehen (#2202)', async () => {
  const { id, cleanup } = seedMultilineLocationEvent('loc-2202-assign');
  try {
    const stored = db.prepare('SELECT location FROM calendar_events WHERE id = ?').get(id).location;
    const res = await call('PUT', `/${id}`, {
      body: {
        title: 'loc-2202-assign',
        location: asSingleLineInput(stored),
        assigned_to: [MARIA.id],
        recurrence_rule: 'FREQ=WEEKLY',
      },
    });
    assert.equal(res.status, 200, `bekommen ${res.status}: ${JSON.stringify(res.body)}`);
    const row = db.prepare('SELECT location, outbound_dirty, assigned_to FROM calendar_events WHERE id = ?').get(id);
    assert.equal(row.assigned_to, MARIA.id, 'die Zuweisung kommt an');
    assert.equal(row.outbound_dirty, 0, 'eine reine Zuweisung darf keinen PUT zum Anbieter vormerken');
    assert.equal(row.location, stored, 'der Ort bleibt Zeichen fuer Zeichen, samt Zeilenumbruechen');
  } finally {
    cleanup();
  }
});

test('PUT /:id - Gegenprobe: ein wirklich geaenderter Ort geht weiter hinaus (#2202)', async () => {
  const { id, cleanup } = seedMultilineLocationEvent('loc-2202-change');
  try {
    const res = await call('PUT', `/${id}`, {
      body: { title: 'loc-2202-change', location: 'Rathaus, Marktplatz 1', assigned_to: [MARIA.id] },
    });
    assert.equal(res.status, 200, `bekommen ${res.status}: ${JSON.stringify(res.body)}`);
    const row = db.prepare('SELECT location, outbound_dirty FROM calendar_events WHERE id = ?').get(id);
    assert.equal(row.location, 'Rathaus, Marktplatz 1');
    assert.equal(row.outbound_dirty, 1, 'eine echte Ortsaenderung muss vorgemerkt werden');

    // Ein geleerter Ort ist ebenfalls eine Aenderung, kein Zeilenumbruch-Rest.
    db.prepare("UPDATE calendar_events SET outbound_dirty = 0, location = 'A\nB' WHERE id = ?").run(id);
    const leer = await call('PUT', `/${id}`, { body: { location: null } });
    assert.equal(leer.status, 200);
    const geleert = db.prepare('SELECT location, outbound_dirty FROM calendar_events WHERE id = ?').get(id);
    assert.equal(geleert.location, null);
    assert.equal(geleert.outbound_dirty, 1);
  } finally {
    cleanup();
  }
});

// ── color_modified: die Farbe fuehrt ihren eigenen Zustand (#899) ──────────────
//
// `user_modified` heisst "an diesem Termin wurde etwas bearbeitet". Der Inbound
// aller drei Anbieter las es als "die Farbe wird lokal gefuehrt" und fror sie
// damit bei jeder Titelaenderung ein. Diese vier Faelle halten die Trennung.

test('PUT /:id — eine Titeländerung fasst color_modified nicht an (#899)', async () => {
  const id = insertEvent({ title: 'COLMOD-TITEL', start_datetime: '2041-05-02T09:00', external_source: 'caldav' });
  const res = await call('PUT', `/${id}`, { body: { title: 'Nur der Titel' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.user_modified, 1, 'bearbeitet wurde ja etwas');
  assert.equal(res.body.data.color_modified, 0, 'aber nicht die Farbe - sonst friert sie ein');
});

test('PUT /:id — eine echte Umfärbung setzt color_modified (#899)', async () => {
  const id = insertEvent({ title: 'COLMOD-FARBE', start_datetime: '2041-05-03T09:00', external_source: 'caldav' });
  const res = await call('PUT', `/${id}`, { body: { color: '#7C3AED' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.color, '#7C3AED');
  assert.equal(res.body.data.color_modified, 1);
});

test('PUT /:id — dieselbe Farbe noch einmal ist keine Umfärbung (#899)', async () => {
  // Das Formular schickt den Bestandswert brav mit. Wuerde schon das Mitschicken
  // zaehlen, waere jede Bearbeitung wieder eine Umfaerbung - und der Unterschied
  // zu user_modified damit gerade wieder eingerissen.
  const id = insertEvent({ title: 'COLMOD-GLEICH', start_datetime: '2041-05-04T09:00', external_source: 'caldav', color: '#007AFF' });
  const res = await call('PUT', `/${id}`, { body: { title: 'Neuer Titel', color: '#007AFF' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.color_modified, 0);
});

test('PUT /:id — dieselbe Farbe in anderer Schreibweise ist keine Umfärbung (#899)', async () => {
  // Die beiden Schreibweisen treffen wirklich aufeinander: der Sync legt seinen
  // Hex in Grossbuchstaben ab (`COLOR:tomato` wird zu `#FF6347`).
  const id = insertEvent({ title: 'COLMOD-CASE', start_datetime: '2041-05-06T09:00', external_source: 'caldav', color: '#FF6347' });
  const res = await call('PUT', `/${id}`, { body: { color: '#ff6347' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.color_modified, 0);
});

test('PUT /:id — eine geleerte Farbe ist eine Aussage und wird vermerkt (#899)', async () => {
  // Der Zustand, den der Ausgang braucht: `color IS NULL AND color_modified = 1`
  // heisst "geleert" und darf beim Anbieter die COLOR-Zeile entfernen. Ohne das
  // Flag waere er von "wir haben nie eine Farbe gelernt" nicht zu unterscheiden.
  const id = insertEvent({ title: 'COLMOD-LEER', start_datetime: '2041-05-05T09:00', external_source: 'caldav', color: '#7C3AED' });
  const res = await call('PUT', `/${id}`, { body: { color: null } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.color, null);
  assert.equal(res.body.data.color_modified, 1);
});

test('PUT /:id — Anhang entfernen', async () => {
  const dataUrl = `data:text/plain;base64,${Buffer.from('weg').toString('base64')}`;
  const created = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Anhang-weg', start_datetime: '2041-06-01T09:00', attachment_data: dataUrl, attachment_name: 'w.txt',
  } });
  const id = created.body.data.id;
  assert.ok(created.body.data.attachment_document_id);
  const res = await call('PUT', `/${id}`, { body: { remove_attachment: true } });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.attachment_document_id, null, 'Anhang entfernt');
});

// ════════════════════════════════════════════════════════════════════════════════
// POST /:id/reset (ICS-Reset)
// ════════════════════════════════════════════════════════════════════════════════

test('POST /:id/reset — 400/404/400-nicht-ics/403/Happy', async () => {
  assert.equal((await call('POST', '/abc/reset')).status, 400);
  assert.equal((await call('POST', '/9999999/reset')).status, 404);

  const local = insertEvent({ title: 'RESET-LOCAL', start_datetime: '2042-01-01T09:00' });
  assert.equal((await call('POST', `/${local}/reset`)).status, 400, 'lokales Event kann nicht zurückgesetzt werden');

  const subId = db.prepare("INSERT INTO ics_subscriptions (name, url, color, created_by, shared) VALUES ('ResetSub','https://x/r.ics','#ABCDEF',2,1)").run().lastInsertRowid;
  const icsEv = insertEvent({ title: 'RESET-ICS', start_datetime: '2042-01-02T09:00', external_source: 'ics', subscription_id: subId, created_by: MARIA.id, user_modified: 1 });
  // Auch die Farbe wurde lokal angefasst - sonst haette die Zusicherung weiter
  // unten keinen Wert: `color_modified` stuende ohnehin auf 0 (#899).
  db.prepare('UPDATE calendar_events SET color_modified = 1 WHERE id = ?').run(icsEv);
  // Tom: weder Event-Creator noch Sub-Creator, non-admin -> 403
  assert.equal((await call('POST', `/${icsEv}/reset`, { actor: TOM })).status, 403);
  // Maria (Event- + Sub-Creator) -> Happy
  const ok = await call('POST', `/${icsEv}/reset`, { actor: MARIA });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.reset, true);
  const zurueckgesetzt = db.prepare('SELECT user_modified AS m, color_modified AS c FROM calendar_events WHERE id=?').get(icsEv);
  assert.equal(zurueckgesetzt.m, 0);
  // Zuruecksetzen heisst "der Feed fuehrt diesen Termin wieder" - das schliesst
  // seine Farbe ein, sonst bliebe ein Flag stehen, das keine Wahl mehr vertritt (#899).
  assert.equal(zurueckgesetzt.c, 0);
});

// D#2330 (Variante A): der Reset stellt den Feed-Stand aus feed_original
// sofort und ohne Netz her - der Titel kommt zurück, ohne auf den Abruf zu warten.
test('POST /:id/reset stellt den Feed-Stand aus feed_original offline her', async () => {
  const subId = db.prepare("INSERT INTO ics_subscriptions (name, url, color, created_by, shared) VALUES ('RestoreSub','https://x/restore.ics','#ABCDEF',2,1)").run().lastInsertRowid;
  const feed = { title: 'Feed-Titel', description: 'Feed-Text', start_datetime: '2042-02-03T10:00', end_datetime: '2042-02-03T11:00', all_day: 0, location: 'Feed-Ort', color: '#112233' };
  // insertEvent verwirft unbekannte Felder, daher feed_original per UPDATE.
  const ev = insertEvent({ title: 'LOKAL', description: 'lokal', start_datetime: '2042-02-03T12:00', end_datetime: '2042-02-03T13:00', location: 'lokal-ort', color: '#445566', external_source: 'ics', subscription_id: subId, created_by: MARIA.id, user_modified: 1 });
  db.prepare('UPDATE calendar_events SET color_modified = 1, feed_original = ? WHERE id = ?').run(JSON.stringify(feed), ev);
  const ok = await call('POST', `/${ev}/reset`, { actor: MARIA });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.restored, true, 'mit gespeichertem Feed-Stand muss restored true sein');
  const row = db.prepare('SELECT title, description, start_datetime AS s, end_datetime AS e, location, color, user_modified AS m, color_modified AS c FROM calendar_events WHERE id = ?').get(ev);
  assert.deepEqual({ ...row }, { title: 'Feed-Titel', description: 'Feed-Text', s: '2042-02-03T10:00', e: '2042-02-03T11:00', location: 'Feed-Ort', color: '#112233', m: 0, c: 0 });
});

// Ein Feed ohne COLOR speichert color null, die Farbe kommt dann vom Kalender
// (cal_color). Der Reset nimmt die lokale Farbe zurück, statt sie zu behalten.
test('POST /:id/reset nimmt die lokale Farbe zurück, wenn der Feed keine trägt', async () => {
  const subId = db.prepare("INSERT INTO ics_subscriptions (name, url, color, created_by, shared) VALUES ('NoColorSub','https://x/nocolor.ics','#ABCDEF',2,1)").run().lastInsertRowid;
  const feed = { title: 'Feed-Titel', description: null, start_datetime: '2042-02-05T10:00', end_datetime: null, all_day: 0, location: null, color: null };
  const ev = insertEvent({ title: 'LOKAL', start_datetime: '2042-02-05T10:00', color: '#445566', external_source: 'ics', subscription_id: subId, created_by: MARIA.id, user_modified: 1 });
  db.prepare('UPDATE calendar_events SET color_modified = 1, feed_original = ? WHERE id = ?').run(JSON.stringify(feed), ev);
  const ok = await call('POST', `/${ev}/reset`, { actor: MARIA });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.restored, true);
  assert.equal(db.prepare('SELECT color FROM calendar_events WHERE id = ?').get(ev).color, null);
});

// Altbestand ohne feed_original: der Reset nimmt das Flag zurück wie bisher,
// meldet aber restored false, damit die Oberfläche den Hinweis zeigt.
test('POST /:id/reset ohne feed_original (Altbestand): restored false, Flag geht auf 0', async () => {
  const subId = db.prepare("INSERT INTO ics_subscriptions (name, url, color, created_by, shared) VALUES ('AltSub','https://x/alt.ics','#ABCDEF',2,1)").run().lastInsertRowid;
  const ev = insertEvent({ title: 'ALT-LOKAL', start_datetime: '2042-02-04T09:00', external_source: 'ics', subscription_id: subId, created_by: MARIA.id, user_modified: 1 });
  const ok = await call('POST', `/${ev}/reset`, { actor: MARIA });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.restored, false);
  assert.equal(db.prepare('SELECT user_modified AS m FROM calendar_events WHERE id = ?').get(ev).m, 0);
});

// feed_original ist der Rohstand für den Reset, kein Feld der Antwort: die
// Lese-Routen (SELECT e.*) dürfen ihn nicht an den Client geben.
test('GET / und GET /:id liefern feed_original nicht aus', async () => {
  const subId = db.prepare("INSERT INTO ics_subscriptions (name, url, color, created_by, shared) VALUES ('LeakSub','https://x/leak.ics','#ABCDEF',2,1)").run().lastInsertRowid;
  const ev = insertEvent({ title: 'LEAK-LISTE', start_datetime: '2036-04-10T09:00', end_datetime: '2036-04-10T10:00', external_source: 'ics', subscription_id: subId, created_by: MARIA.id });
  db.prepare('UPDATE calendar_events SET feed_original = ? WHERE id = ?').run(JSON.stringify({ title: 'LEAK-FEED' }), ev);
  const list = await call('GET', '/?from=2036-04-01&to=2036-04-30', { actor: MARIA });
  assert.equal(list.status, 200);
  const item = list.body.data.find((e) => e.id === ev);
  assert.ok(item, 'Termin in der Liste');
  assert.equal('feed_original' in item, false, 'GET / darf feed_original nicht enthalten');
  const one = await call('GET', `/${ev}`, { actor: MARIA });
  assert.equal(one.status, 200);
  assert.equal('feed_original' in one.body.data, false, 'GET /:id darf feed_original nicht enthalten');
});

// ════════════════════════════════════════════════════════════════════════════════
// POST /:id/exceptions (EXDATE, #489)
// ════════════════════════════════════════════════════════════════════════════════

test('POST /:id/exceptions — 400 bei ungültiger ID/Datum', async () => {
  assert.equal((await call('POST', '/abc/exceptions', { body: { date: '2042-02-01' } })).status, 400);
  const serie = insertEvent({ title: 'EXC-SERIE', start_datetime: '2042-02-01T09:00', recurrence_rule: 'FREQ=DAILY' });
  assert.equal((await call('POST', `/${serie}/exceptions`, { body: { date: '02.02.2042' } })).status, 400);
});

test('POST /:id/exceptions — 404 + 400 keine Serie + 400 extern', async () => {
  assert.equal((await call('POST', '/9999999/exceptions', { body: { date: '2042-02-01' } })).status, 404);
  const single = insertEvent({ title: 'EXC-SINGLE', start_datetime: '2042-02-03T09:00' });
  assert.equal((await call('POST', `/${single}/exceptions`, { body: { date: '2042-02-03' } })).status, 400, 'keine Serie');
  const extern = insertEvent({ title: 'EXC-EXT', start_datetime: '2042-02-04T09:00', recurrence_rule: 'FREQ=DAILY', calendar_ref_id: 1 });
  assert.equal((await call('POST', `/${extern}/exceptions`, { body: { date: '2042-02-04' } })).status, 400, 'externe Serie gesperrt');
});

test('single event PUT ignores irrelevant orphan confirmation metadata', async () => {
  const id = insertEvent({ title: 'Single confirmation', start_datetime: '2042-02-03T09:00' });
  // Seit #2810 prueft das Schema die Form (`integer >= 0`): was keine solche
  // Zahl ist (`null`, Text, `-1`), ist eine 400, bevor der Handler sie
  // ignorieren koennte; eine Zahl ohne Bedeutung fuer einen Einzeltermin bleibt
  // ohne Wirkung.
  for (const count of [0, 3, null, 'obsolete metadata', -1]) {
    const valid = Number.isInteger(count) && Number(count) >= 0;
    const result = await call('PUT', `/${id}`, {
      body: { title: 'Still editable', confirmed_orphan_count: count },
    });
    assert.equal(result.status, valid ? 200 : 400, JSON.stringify(count));
    if (valid) assert.equal(result.body.data.title, 'Still editable');
    else assert.equal(result.body.reason, 'validation');
  }
});

test('local outbound targets retain legacy exception scopes without linked overrides', async () => {
  for (const target of [
    { target_google_calendar_id: 'family' },
    { target_caldav_account_id: 1, target_caldav_calendar_url: '/family/' },
    { target_outlook_account_id: 1, target_outlook_calendar_id: 'family' },
  ]) {
    const id = insertEvent({ title: 'Outbound legacy', start_datetime: '2042-02-01T09:00', recurrence_rule: 'FREQ=DAILY' });
    for (const [field, value] of Object.entries(target)) {
      db.prepare(`UPDATE calendar_events SET ${field} = ? WHERE id = ?`).run(value, id);
    }
    const event = (await call('GET', `/${id}`)).body.data;
    assert.equal(event.is_local_recurring_series, true);
    assert.equal(event.can_override_occurrence, false);
    assert.equal(event.can_detach_occurrence, true);
    assert.equal((await call('POST', `/${id}/exceptions`, { body: { date: '2042-02-03' } })).status, 201);
    assert.equal((await call('PUT', `/${id}/occurrences/2042-02-04`, { body: { title: 'Must stay legacy' } })).status, 400);
  }
});

test('generated local series retain legacy per-occurrence detach capability', async () => {
  const generatedOwners = [
    ['birthday', (id) => db.prepare(`
      INSERT INTO birthdays (name, birth_date, calendar_event_id, created_by)
      VALUES ('Legacy birthday scope', '2000-02-02', ?, 1)
    `).run(id)],
    ['name day', (id) => db.prepare(`
      INSERT INTO birthdays (name, birth_date, name_day, name_day_calendar_event_id, created_by)
      VALUES ('Legacy name-day scope', '2000-02-02', '02-02', ?, 1)
    `).run(id)],
    ['housekeeping', (id) => db.prepare(`
      INSERT INTO housekeeping_work_sessions
        (check_in, daily_rate, extras, calendar_event_id, created_by)
      VALUES ('2047-02-02T09:00:00', 0, 0, ?, 1)
    `).run(id)],
  ];

  for (const [label, configure] of generatedOwners) {
    const id = insertEvent({
      title: `Generated ${label}`,
      start_datetime: '2047-02-02T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
    });
    configure(id);

    const event = (await call('GET', `/${id}`)).body.data;
    assert.equal(event.is_local_recurring_series, true, label);
    assert.equal(event.can_override_occurrence, false, label);
    assert.equal(event.can_detach_occurrence, true, label);
    const detached = await call('POST', `/${id}/exceptions`, {
      body: { date: '2047-02-03' },
    });
    assert.equal(detached.status, 201, label);
  }
});

test('POST /:id/exceptions — sichtbare Nicht-Eigentümer dürfen wie bei der ganzen Serie ändern', async () => {
  const serie = insertEvent({ title: 'EXC-OK', start_datetime: '2042-03-01T09:00', recurrence_rule: 'FREQ=DAILY', created_by: MARIA.id });
  const ok = await call('POST', `/${serie}/exceptions`, { actor: TOM, body: { date: '2042-03-05' } });
  assert.equal(ok.status, 201);
  // Die alte Form als Eingabe, gespeichert der exakte Schluessel (#2034).
  assert.equal(ok.body.data.exception_date, '2042-03-05T09:00:00');
  assert.equal(ok.body.data.recurrence_id, '2042-03-05T09:00:00');
  const row = db.prepare('SELECT COUNT(*) AS n FROM calendar_event_exceptions WHERE event_id=? AND exception_date=?').get(serie, '2042-03-05T09:00:00');
  assert.equal(row.n, 1);
});

test('POST /:id/exceptions - recurrence_id in Format A, kein Vorkommen 400 (#2034)', async () => {
  const serie = insertEvent({ title: 'EXC-A', start_datetime: '2042-03-01T09:00', recurrence_rule: 'FREQ=DAILY', created_by: MARIA.id });
  const exact = await call('POST', `/${serie}/exceptions`, { actor: TOM, body: { recurrence_id: '2042-03-06T09:00:00' } });
  assert.equal(exact.status, 201);
  assert.equal(exact.body.data.recurrence_id, '2042-03-06T09:00:00');
  const offRule = await call('POST', `/${serie}/exceptions`, { actor: TOM, body: { recurrence_id: '2042-03-06T10:00:00' } });
  assert.equal(offRule.status, 400);
  assert.equal(offRule.body.reason, 'invalid_recurrence_id');
  const malformed = await call('POST', `/${serie}/exceptions`, { actor: TOM, body: { recurrence_id: '06.03.2042' } });
  assert.equal(malformed.status, 400);
  // Beide 400er tragen einen Grund (#1909-Muster), der Browser hat fuer
  // beide einen Satz.
  assert.equal(malformed.body.reason, 'malformed_recurrence_id');
  const malformedDate = await call('POST', `/${serie}/exceptions`, { actor: TOM, body: { date: '06.03.2042' } });
  assert.equal(malformedDate.status, 400);
  assert.equal(malformedDate.body.reason, 'malformed_recurrence_id');
  assert.deepEqual(db.prepare(
    'SELECT exception_date FROM calendar_event_exceptions WHERE event_id = ? ORDER BY exception_date'
  ).all(serie).map((r) => r.exception_date), ['2042-03-06T09:00:00']);
});

test('POST /:id/exceptions — fremde private Serie bleibt auch für Admin unsichtbar', async () => {
  const serie = insertEvent({
    title: 'EXC-PRIVATE',
    start_datetime: '2042-04-01T09:00',
    recurrence_rule: 'FREQ=DAILY',
    created_by: MARIA.id,
    visibility: 'private',
  });
  for (const requestActor of [TOM, ADMIN]) {
    const response = await call('POST', `/${serie}/exceptions`, {
      actor: requestActor,
      body: { date: '2042-04-02' },
    });
    assert.equal(response.status, 404);
  }
  assert.equal(db.prepare(
    'SELECT COUNT(*) AS count FROM calendar_event_exceptions WHERE event_id = ?'
  ).get(serie).count, 0);
});

// ════════════════════════════════════════════════════════════════════════════════
// Linked local occurrence mutations (#975)
// ════════════════════════════════════════════════════════════════════════════════

test('PUT /:seriesId/occurrences/:recurrenceId uses whole-series visibility rights', async () => {
  const seriesId = insertEvent({
    title: 'Occurrence auth',
    start_datetime: '2046-01-01T09:00:00',
    end_datetime: '2046-01-01T10:00:00',
    recurrence_rule: 'FREQ=DAILY',
    created_by: MARIA.id,
  });

  const creator = await call('PUT', `/${seriesId}/occurrences/2046-01-02`, {
    actor: MARIA,
    body: { title: 'Creator override' },
  });
  assert.equal(creator.status, 200);
  assert.equal(creator.body.data.series_id, seriesId);
  assert.equal(creator.body.data.recurrence_id, '2046-01-02T09:00:00');

  const visibleMember = await call('PUT', `/${seriesId}/occurrences/2046-01-02`, {
    actor: TOM,
    body: { title: 'Non-owner override' },
  });
  assert.equal(visibleMember.status, 200);
  assert.equal(visibleMember.body.data.title, 'Non-owner override');

  const admin = await call('PUT', `/${seriesId}/occurrences/2046-01-02`, {
    actor: ADMIN,
    body: { title: 'Admin override' },
  });
  assert.equal(admin.status, 200);
  assert.equal(admin.body.data.title, 'Admin override');
  assert.equal(db.prepare(
    'SELECT COUNT(*) AS count FROM calendar_events WHERE recurrence_parent_id = ?'
  ).get(seriesId).count, 1);
});

// Ein Vorkommen traegt eine eigene Sichtbarkeit. Wer es nicht sieht, bekommt auf
// jedem Weg dieselbe 404 wie auf eine unsichtbare Serie - nicht dessen Inhalt,
// auch wenn die Serie selbst sichtbar ist, und auch nicht als Administrator (#474).
test('a hidden occurrence of a visible series answers 404 on every occurrence route', async () => {
  const seriesId = insertEvent({
    title: 'OCC-HIDDEN-SERIES', start_datetime: '2058-03-04T09:00', recurrence_rule: 'FREQ=WEEKLY',
    created_by: TOM.id, visibility: 'all',
  });
  /** @param {string} day @param {any} body */
  const hide = async (day, body) => {
    const res = await call('PUT', `/${seriesId}/occurrences/${day}`, /** @type {any} */ ({ actor: TOM, body }));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return Number(res.body.data.id);
  };
  const first = await hide('2058-03-04', { title: 'OCC-HIDDEN-FIRST', visibility: 'private' });
  const middle = await hide('2058-03-18', { title: 'OCC-HIDDEN-MIDDLE', visibility: 'private', ...uploadBody('occ-hidden') });
  const assignees = await hide('2058-03-25', { title: 'OCC-HIDDEN-ASSIGNEES', visibility: 'assignees', assigned_to: [ADMIN.id] });
  const state = () => JSON.stringify([
    db.prepare('SELECT * FROM calendar_events WHERE id = ? OR recurrence_parent_id = ? ORDER BY id').all(seriesId, seriesId),
    db.prepare('SELECT * FROM calendar_event_exceptions WHERE event_id = ? ORDER BY exception_date').all(seriesId),
  ]);
  const before = state();

  for (const [actorNow, day] of /** @type {[any, string][]} */ ([
    [MARIA, '2058-03-04'], [MARIA, '2058-03-18'], [MARIA, '2058-03-25'], [ADMIN, '2058-03-18'],
  ])) {
    for (const [method, suffix, body] of /** @type {[string, string, any][]} */ ([
      ['PUT', '', { countdown: true }],
      ['PUT', '', { visibility: 'all' }],
      ['PUT', '', { remove_attachment: true }],
      ['PUT', '/following', { color: '#112233' }],
      ['DELETE', '', undefined],
      ['DELETE', '/following', undefined],
    ])) {
      const res = await call(method, `/${seriesId}/occurrences/${day}${suffix}`, /** @type {any} */ ({ actor: actorNow, body }));
      assert.deepEqual([res.status, res.body], [404, SERIES_GONE], `${method} ${day}${suffix} ${JSON.stringify(body)}`);
    }
  }
  assert.equal(state(), before, 'nichts geaendert');
  for (const id of [first, middle, assignees]) {
    assert.equal((await call('GET', `/${id}`, { actor: MARIA })).status, 404);
  }
  const listed = await call('GET', '/?from=2058-03-01&to=2058-03-31', { actor: MARIA });
  assert.doesNotMatch(JSON.stringify(listed.body), /OCC-HIDDEN-(FIRST|MIDDLE|ASSIGNEES)/);

  // Gegenprobe: die sichtbaren Vorkommen bleiben aenderbar, und wer das
  // Vorkommen sieht, aendert es wie bisher.
  assert.equal((await call('PUT', `/${seriesId}/occurrences/2058-03-11`, /** @type {any} */ ({ actor: MARIA, body: { title: 'offen' } }))).status, 200);
  assert.equal((await call('PUT', `/${seriesId}/occurrences/2058-03-25`, /** @type {any} */ ({ actor: ADMIN, body: { countdown: true } }))).status, 200);
  assert.equal((await call('PUT', `/${seriesId}/occurrences/2058-03-18`, /** @type {any} */ ({ actor: TOM, body: { countdown: true } }))).status, 200);
  assert.equal((await call('DELETE', `/${seriesId}/occurrences/2058-03-04`, { actor: TOM })).status, 204);
});

test('an occurrence hidden while an attachment is uploaded answers 404', async () => {
  const seriesId = insertEvent({
    title: 'OCC-UPLOAD-HIDDEN', start_datetime: '2058-05-01T09:00', recurrence_rule: 'FREQ=DAILY',
    created_by: TOM.id, visibility: 'all',
  });
  const answer = await duringUpload('drive-occ-hidden',
    () => call('PUT', `/${seriesId}/occurrences/2058-05-03`, /** @type {any} */ ({ actor: MARIA, body: { title: 'Maria', ...uploadBody('occ-hidden-late') } })),
    async () => {
      assert.equal((await call('PUT', `/${seriesId}/occurrences/2058-05-03`, /** @type {any} */ ({ actor: TOM, body: { visibility: 'private' } }))).status, 200);
    });
  assert.deepEqual([answer.status, answer.body], [404, SERIES_GONE]);
});

test('generic child-id PUT and DELETE cannot bypass occurrence routing or metadata', async () => {
  for (const method of ['PUT', 'DELETE']) {
    for (const [label, requestActor, expectedStatus, expectedReason] of [
      ['creator', MARIA, 400, 'calendar_occurrence_route_required'],
      ['admin', ADMIN, 400, 'calendar_occurrence_route_required'],
      ['visible non-owner', TOM, 400, 'calendar_occurrence_route_required'],
    ]) {
      const seriesId = insertEvent({
        title: `Direct child ${method} ${label}`,
        start_datetime: '2046-01-10T09:00:00',
        recurrence_rule: 'FREQ=DAILY',
        created_by: MARIA.id,
      });
      const created = await call('PUT', `/${seriesId}/occurrences/2046-01-11`, {
        actor: MARIA,
        body: { title: 'Owned occurrence title' },
      });
      assert.equal(created.status, 200);
      const childId = Number(created.body.data.id);

      const response = await call(method, `/${childId}`, {
        actor: requestActor,
        body: method === 'PUT' ? { title: 'Bypass attempt' } : undefined,
      });
      assert.equal(response.status, expectedStatus, `${method} ${label}`);
      assert.equal(response.body.code, expectedStatus, `${method} ${label}`);
      assert.equal(response.body.reason, expectedReason, `${method} ${label}`);
      assert.deepEqual({ ...db.prepare(`
        SELECT title, recurrence_parent_id, recurrence_id, overridden_fields
        FROM calendar_events WHERE id = ?
      `).get(childId) }, {
        title: 'Owned occurrence title',
        recurrence_parent_id: seriesId,
        recurrence_id: '2046-01-11T09:00:00',
        overridden_fields: '["title"]',
      });
      assert.equal(db.prepare(`
        SELECT COUNT(*) AS count FROM calendar_event_exceptions
        WHERE event_id = ? AND exception_date = '2046-01-11T09:00:00'
      `).get(seriesId).count, 1);
    }
  }
});

test('all occurrence operations hide invisible series before ownership checks', async () => {
  const operations = [
    ['only PUT', 'PUT', (id) => `/${id}/occurrences/2046-01-21`, { title: 'Visible edit' }, 200],
    ['only DELETE', 'DELETE', (id) => `/${id}/occurrences/2046-01-21`, undefined, 204],
    ['following PUT', 'PUT', (id) => `/${id}/occurrences/2046-01-21/following`, {
      title: 'Visible split', recurrence_rule: 'FREQ=DAILY',
    }, 201],
    ['following DELETE', 'DELETE', (id) => `/${id}/occurrences/2046-01-21/following`, undefined, 204],
  ];

  for (const [label, method, route, body, successStatus] of operations) {
    const missing = await call(method, route(99999999), {
      actor: MARIA,
      body,
    });
    assert.equal(missing.status, 404, `${label} missing`);
    assert.equal(missing.body.code, 404, `${label} missing code`);

    for (const hiddenActor of [MARIA, ADMIN]) {
      const hiddenId = insertEvent({
        title: `${label} hidden`,
        start_datetime: '2046-01-20T09:00:00',
        recurrence_rule: 'FREQ=DAILY',
        created_by: TOM.id,
        visibility: 'private',
      });
      const hidden = await call(method, route(hiddenId), { actor: hiddenActor, body });
      assert.equal(hidden.status, 404, `${label} hidden from ${hiddenActor.role}`);
      assert.equal(hidden.body.code, 404, `${label} hidden code`);
    }

    const assignedId = insertEvent({
      title: `${label} assigned`,
      start_datetime: '2046-01-20T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
      created_by: TOM.id,
      visibility: 'assignees',
    });
    assignEvent(assignedId, MARIA.id);
    const assigned = await call(method, route(assignedId), { actor: MARIA, body });
    assert.equal(assigned.status, successStatus, `${label} visible assignee`);

    const creatorId = insertEvent({
      title: `${label} creator`,
      start_datetime: '2046-01-20T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
      created_by: MARIA.id,
      visibility: 'private',
    });
    const creator = await call(method, route(creatorId), { actor: MARIA, body });
    assert.equal(creator.status, successStatus, `${label} creator`);

    const adminId = insertEvent({
      title: `${label} admin`,
      start_datetime: '2046-01-20T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
      created_by: MARIA.id,
      visibility: 'all',
    });
    const admin = await call(method, route(adminId), { actor: ADMIN, body });
    assert.equal(admin.status, successStatus, `${label} admin`);
  }
});

test('occurrence PUT distinguishes missing, ineligible and invalid original slots', async () => {
  const missing = await call('PUT', '/9999999/occurrences/2046-02-01', {
    body: { title: 'Missing' },
  });
  assert.equal(missing.status, 404);

  const invalidId = insertEvent({
    title: 'Invalid identity',
    start_datetime: '2046-02-02T09:00:00',
    recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO',
  });
  const invalid = await call('PUT', `/${invalidId}/occurrences/2046-02-03`, {
    body: { title: 'Not a Tuesday series' },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.code, 400);
  assert.equal(invalid.body.reason, 'invalid_recurrence_id');
  assert.match(invalid.body.error, /occurrence.*series/);
});

test('occurrence PUT refuses every provider-owned, imported, generated and outbound-targeted series', async () => {
  const subscriptionId = db.prepare(`
    INSERT INTO ics_subscriptions (name, url, color, created_by, shared)
    VALUES ('Occurrence boundary', 'https://example.test/occurrence.ics', '#123456', 1, 0)
  `).run().lastInsertRowid;
  const calendarRefId = db.prepare(`
    INSERT INTO external_calendars (source, external_id, name, color)
    VALUES ('google', 'occurrence-boundary', 'Occurrence boundary', '#123456')
  `).run().lastInsertRowid;
  const outlookAccountId = db.prepare(`
    INSERT INTO outlook_accounts (name, access_token, refresh_token)
    VALUES ('Occurrence boundary', 'token', 'refresh')
  `).run().lastInsertRowid;
  const classifications = [
    ['Google provider', (id) => db.prepare("UPDATE calendar_events SET external_source = 'google' WHERE id = ?").run(id)],
    ['Apple provider', (id) => db.prepare("UPDATE calendar_events SET external_source = 'apple' WHERE id = ?").run(id)],
    ['CalDAV provider', (id) => db.prepare("UPDATE calendar_events SET external_source = 'caldav' WHERE id = ?").run(id)],
    ['ICS subscription source', (id) => db.prepare("UPDATE calendar_events SET external_source = 'ics', subscription_id = ? WHERE id = ?").run(subscriptionId, id)],
    ['ICS imported UID', (id) => db.prepare("UPDATE calendar_events SET external_calendar_id = 'uid::20460202' WHERE id = ?").run(id)],
    ['provider object URL', (id) => db.prepare("UPDATE calendar_events SET external_object_url = 'https://dav.test/event.ics' WHERE id = ?").run(id)],
    ['provider calendar reference', (id) => db.prepare('UPDATE calendar_events SET calendar_ref_id = ? WHERE id = ?').run(calendarRefId, id)],
    ['Google target', (id) => db.prepare("UPDATE calendar_events SET target_google_calendar_id = 'family@test' WHERE id = ?").run(id)],
    ['CalDAV account target', (id) => db.prepare('UPDATE calendar_events SET target_caldav_account_id = 1 WHERE id = ?').run(id)],
    ['CalDAV calendar target', (id) => db.prepare("UPDATE calendar_events SET target_caldav_calendar_url = 'https://dav.test/cal/' WHERE id = ?").run(id)],
    ['Outlook account target', (id) => db.prepare('UPDATE calendar_events SET target_outlook_account_id = 1 WHERE id = ?').run(id)],
    ['Outlook calendar target', (id) => db.prepare("UPDATE calendar_events SET target_outlook_calendar_id = 'outlook-cal' WHERE id = ?").run(id)],
    ['birthday owner', (id) => db.prepare(`
      INSERT INTO birthdays (name, birth_date, calendar_event_id, created_by)
      VALUES ('Boundary birthday', '2000-02-02', ?, 1)
    `).run(id)],
    ['name-day owner', (id) => db.prepare(`
      INSERT INTO birthdays (name, birth_date, name_day, name_day_calendar_event_id, created_by)
      VALUES ('Boundary name day', '2000-02-02', '02-02', ?, 1)
    `).run(id)],
    ['housekeeping owner', (id) => db.prepare(`
      INSERT INTO housekeeping_work_sessions
        (check_in, daily_rate, extras, calendar_event_id, created_by)
      VALUES ('2046-02-02T09:00:00', 0, 0, ?, 1)
    `).run(id)],
    ['Outlook push link', (id) => db.prepare(`
      INSERT INTO outlook_event_links
        (event_id, account_id, outlook_calendar_id, outlook_event_id)
      VALUES (?, ?, 'outlook-cal', 'outlook-event')
    `).run(id, outlookAccountId)],
    ['Outlook auto-sync', (id) => {
      const accountId = db.prepare(`
        INSERT INTO outlook_accounts
          (name, access_token, refresh_token, auto_sync_calendar_id, owner_user_id)
        VALUES ('Occurrence auto-sync', 'token', 'refresh', 'outlook-cal', 1)
      `).run().lastInsertRowid;
      db.prepare(`INSERT INTO outlook_calendar_selection
        (account_id, calendar_id, calendar_name, can_edit, enabled)
        VALUES (?, 'outlook-cal', 'Outlook', 1, 1)`).run(accountId);
      return () => db.prepare('DELETE FROM outlook_accounts WHERE id = ?').run(accountId);
    }],
  ];
  for (const [label, configure] of classifications) {
    const seriesId = insertEvent({
      title: label,
      start_datetime: '2046-02-02T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
    });
    const cleanup = configure(seriesId);
    const response = await call('PUT', `/${seriesId}/occurrences/2046-02-03`, {
      body: { title: `${label} override` },
    });
    if (typeof cleanup === 'function') cleanup();
    assert.equal(response.status, 400, label);
    assert.equal(response.body.code, 400, label);
    assert.equal(response.body.reason, 'ineligible_series', label);
    assert.equal(db.prepare(
      'SELECT COUNT(*) AS count FROM calendar_events WHERE recurrence_parent_id = ?'
    ).get(seriesId).count, 0, label);
    assert.equal(db.prepare(
      'SELECT COUNT(*) AS count FROM calendar_event_exceptions WHERE event_id = ?'
    ).get(seriesId).count, 0, `${label} EXDATE`);
  }
});

test('Outlook account activation reports linked override conflicts with an exact count', async () => {
  const existingLinkedCandidateCount = db.prepare(`
    SELECT COUNT(*) AS count
    FROM calendar_events e
    WHERE e.external_source = 'local'
      AND e.recurrence_parent_id IS NULL
      AND EXISTS (SELECT 1 FROM calendar_events child WHERE child.recurrence_parent_id = e.id)
      AND (
        e.visibility = 'all'
        OR e.created_by = ?
        OR (e.visibility = 'assignees' AND EXISTS (
          SELECT 1 FROM event_assignments ea
          WHERE ea.event_id = e.id AND ea.user_id = ?
        ))
      )
  `).get(ADMIN.id, ADMIN.id).count;
  const accountId = db.prepare(`
    INSERT INTO outlook_accounts
      (name, access_token, refresh_token, owner_user_id)
    VALUES ('Route activation guard', 'token', 'refresh', ?)
  `).run(ADMIN.id).lastInsertRowid;
  db.prepare(`
    INSERT INTO outlook_calendar_selection
      (account_id, calendar_id, calendar_name, can_edit, enabled)
    VALUES (?, 'route-guard-cal', 'Route guard', 1, 0)
  `).run(accountId);
  const masterId = insertEvent({
    title: 'Route activation series',
    recurrence_rule: 'FREQ=DAILY',
    visibility: 'all',
  });
  const childId = insertEvent({ title: 'Route activation occurrence' });
  db.prepare(`
    UPDATE calendar_events
    SET recurrence_parent_id = ?, recurrence_id = '2035-03-11', overridden_fields = '["title"]'
    WHERE id = ?
  `).run(masterId, childId);

  const response = await call('PUT', `/outlook/accounts/${accountId}`, {
    actor: ADMIN,
    body: { autoSyncCalendarId: 'route-guard-cal' },
  });
  const stored = db.prepare('SELECT auto_sync_calendar_id FROM outlook_accounts WHERE id = ?')
    .get(accountId).auto_sync_calendar_id;
  db.prepare('DELETE FROM calendar_events WHERE id = ?').run(masterId);
  db.prepare('DELETE FROM outlook_accounts WHERE id = ?').run(accountId);

  assert.equal(response.status, 409);
  assert.deepEqual(response.body, {
    error: response.body.error,
    code: 409,
    conflict: 'outlook_auto_sync_overrides',
    reason: 'outlook_auto_sync_overrides',
    linked_override_count: existingLinkedCandidateCount + 1,
  });
  assert.ok(response.body.error.length > 0);
  assert.equal(stored, null);
});

test('Outlook calendar enabling reports an override conflict and preserves disabled selection', async () => {
  const accountId = db.prepare(`
    INSERT INTO outlook_accounts (name, access_token, refresh_token)
    VALUES ('Route selection guard', 'token', 'refresh')
  `).run().lastInsertRowid;
  db.prepare(`
    INSERT INTO outlook_calendar_selection
      (account_id, calendar_id, calendar_name, can_edit, enabled)
    VALUES (?, 'selection-guard-cal', 'Selection guard', 1, 0)
  `).run(accountId);
  const masterId = insertEvent({
    title: 'Selection guard series', recurrence_rule: 'FREQ=DAILY',
  });
  db.prepare("UPDATE calendar_events SET target_outlook_account_id = ?, target_outlook_calendar_id = 'selection-guard-cal' WHERE id = ?")
    .run(accountId, masterId);
  const childId = insertEvent({ title: 'Selection guard occurrence' });
  db.prepare(`
    UPDATE calendar_events
    SET recurrence_parent_id = ?, recurrence_id = '2035-03-11', overridden_fields = '["title"]'
    WHERE id = ?
  `).run(masterId, childId);
  const response = await call('PATCH', `/outlook/accounts/${accountId}/calendars`, {
    actor: ADMIN,
    body: { calendarId: 'selection-guard-cal', enabled: true },
  });
  const stored = db.prepare('SELECT enabled FROM outlook_calendar_selection WHERE account_id = ?')
    .get(accountId).enabled;
  db.prepare('DELETE FROM calendar_events WHERE id = ?').run(masterId);
  db.prepare('DELETE FROM outlook_accounts WHERE id = ?').run(accountId);

  assert.equal(response.status, 409);
  assert.equal(response.body.code, 409);
  assert.equal(response.body.conflict, 'outlook_auto_sync_overrides');
  assert.equal(response.body.linked_override_count, 1);
  assert.ok(response.body.error.length > 0);
  assert.equal(stored, 0);
});

test('restored Outlook write access never sends existing linked children through legacy mutations', async () => {
  const { requestCalendarOccurrenceMutation, requestCalendarOccurrenceDelete } =
    await import('../public/utils/recurrence-scope.ts');
  const accountId = db.prepare(`INSERT INTO outlook_accounts
    (name, access_token, refresh_token, auto_sync_calendar_id, owner_user_id)
    VALUES ('Restored write access', 'token', 'refresh', 'restored-cal', 2)`).run().lastInsertRowid;
  db.prepare(`INSERT INTO outlook_calendar_selection
    (account_id, calendar_id, calendar_name, can_edit, enabled)
    VALUES (?, 'restored-cal', 'Restored', 0, 1)`).run(accountId);
  const seriesId = insertEvent({ title: 'Restored rights series',
    start_datetime: '2046-03-01T09:00:00', recurrence_rule: 'FREQ=DAILY' });
  try {
    const created = await call('PUT', `/${seriesId}/occurrences/2046-03-02`, { body: { title: 'Linked' } });
    assert.equal(created.status, 200);
    const childId = created.body.data.id;
    db.prepare('UPDATE outlook_calendar_selection SET can_edit = 1 WHERE account_id = ?').run(accountId);
    const writes = [];
    const api = Object.fromEntries(['post', 'put', 'delete'].map((method) => [method, async (path, body) => {
      writes.push({ method, path });
      const response = await call(method.toUpperCase(), path.replace(/^\/calendar/, ''), { body });
      if (response.status >= 400) throw Object.assign(new Error(response.body.error), {
        status: response.status, data: response.body,
      });
      return response.body;
    }]));
    for (const id of [seriesId, childId]) {
      const event = (await call('GET', `/${id}`)).body.data;
      assert.equal(event.is_local_recurring_series, true);
      assert.equal(event.can_override_occurrence, false);
      assert.equal(event.can_detach_occurrence, false, 'existing linked state must never become legacy');
    }
    const event = (await call('GET', `/${childId}`)).body.data;
    await assert.rejects(requestCalendarOccurrenceDelete({ api, event, scope: 'this' }), { status: 400 });
    await assert.rejects(requestCalendarOccurrenceMutation({ api, event, scope: 'this', body: { title: 'Duplicate' } }),
      (error) => error.status === 400 && /switched off/i.test(error.data.error));
    assert.equal(writes.some((write) => write.method === 'post'), false);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE recurrence_parent_id = ?').get(seriesId).n, 1);
    const disabled = await call('PATCH', `/outlook/accounts/${accountId}/calendars`, {
      body: { calendarId: 'restored-cal', enabled: false },
    });
    assert.equal(disabled.status, 200);
    const recovered = (await call('GET', `/${childId}`)).body.data;
    assert.equal(recovered.can_override_occurrence, true);
    const updated = await requestCalendarOccurrenceMutation({ api, event: recovered, scope: 'this', body: { title: 'Recovered' } });
    assert.equal(updated.data.id, childId);
    assert.equal(updated.data.title, 'Recovered');
    await requestCalendarOccurrenceDelete({ api, event: recovered, scope: 'this' });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE recurrence_parent_id = ?').get(seriesId).n, 0);
  } finally {
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(seriesId);
    db.prepare('DELETE FROM outlook_accounts WHERE id = ?').run(accountId);
  }
});

test('occurrence route rolls back child creation when EXDATE insertion fails', async () => {
  const seriesId = insertEvent({
    title: 'Route rollback',
    start_datetime: '2046-03-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  db.exec(`
    CREATE TRIGGER fail_route_occurrence_exception
    BEFORE INSERT ON calendar_event_exceptions
    WHEN NEW.event_id = ${Number(seriesId)}
    BEGIN SELECT RAISE(ABORT, 'route probe'); END;
  `);

  const response = await call('PUT', `/${seriesId}/occurrences/2046-03-02`, {
    body: { title: 'Must roll back' },
  });

  assert.equal(response.status, 500);
  assert.equal(db.prepare(
    'SELECT COUNT(*) AS count FROM calendar_events WHERE recurrence_parent_id = ?'
  ).get(seriesId).count, 0);
  assert.equal(db.prepare(
    'SELECT COUNT(*) AS count FROM calendar_event_exceptions WHERE event_id = ?'
  ).get(seriesId).count, 0);
  db.exec('DROP TRIGGER fail_route_occurrence_exception;');
});

test('occurrence rollback removes a staged attachment from external storage', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuvomi-occurrence-attach-'));
  const previousEnabled = process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
  const previousPath = process.env.DOCUMENT_STORAGE_LOCAL_PATH;
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'true';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = dir;
  const seriesId = insertEvent({
    title: 'Occurrence attachment rollback',
    start_datetime: '2046-03-10T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  db.exec(`
    CREATE TRIGGER fail_route_occurrence_attachment
    BEFORE INSERT ON calendar_event_exceptions
    WHEN NEW.event_id = ${Number(seriesId)}
    BEGIN SELECT RAISE(ABORT, 'attachment route probe'); END;
  `);

  try {
    const response = await call('PUT', `/${seriesId}/occurrences/2046-03-11`, {
      body: {
        title: 'Must roll back with attachment',
        attachment_name: 'rollback.txt',
        attachment_data: `data:text/plain;base64,${Buffer.from('rollback').toString('base64')}`,
      },
    });
    assert.equal(response.status, 500);
    const entries = await fs.readdir(dir, { withFileTypes: true, recursive: true });
    assert.equal(entries.filter((entry) => entry.isFile()).length, 0);
    assert.equal(db.prepare(`
      SELECT COUNT(*) AS count FROM family_documents WHERE original_name = 'rollback.txt'
    `).get().count, 0);
  } finally {
    db.exec('DROP TRIGGER fail_route_occurrence_attachment;');
    if (previousEnabled === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
    else process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = previousEnabled;
    if (previousPath === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_PATH;
    else process.env.DOCUMENT_STORAGE_LOCAL_PATH = previousPath;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('following conflict removes a staged attachment before returning 409', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuvomi-following-conflict-'));
  const previousEnabled = process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
  const previousPath = process.env.DOCUMENT_STORAGE_LOCAL_PATH;
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'true';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = dir;
  const seriesId = insertEvent({
    title: 'Following conflict attachment',
    start_datetime: '2046-03-20T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  await call('PUT', `/${seriesId}/occurrences/2046-03-21`, {
    body: { title: 'Future override' },
  });

  try {
    const response = await call('PUT', `/${seriesId}/occurrences/2046-03-20/following`, {
      body: {
        recurrence_rule: 'FREQ=WEEKLY;BYDAY=TU',
        attachment_name: 'conflict.txt',
        attachment_data: `data:text/plain;base64,${Buffer.from('conflict').toString('base64')}`,
      },
    });
    assert.equal(response.status, 409);
    const entries = await fs.readdir(dir, { withFileTypes: true, recursive: true });
    assert.equal(entries.filter((entry) => entry.isFile()).length, 0);
    assert.equal(db.prepare(`
      SELECT COUNT(*) AS count FROM family_documents WHERE original_name = 'conflict.txt'
    `).get().count, 0);
  } finally {
    if (previousEnabled === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
    else process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = previousEnabled;
    if (previousPath === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_PATH;
    else process.env.DOCUMENT_STORAGE_LOCAL_PATH = previousPath;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('following rejects an empty successor before attachment persistence', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuvomi-empty-successor-'));
  const previousEnabled = process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
  const previousPath = process.env.DOCUMENT_STORAGE_LOCAL_PATH;
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'true';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = dir;
  const seriesId = insertEvent({
    title: 'Empty successor source',
    start_datetime: '2026-01-15T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });

  try {
    const response = await call('PUT', `/${seriesId}/occurrences/2026-01-16/following`, {
      body: {
        recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260120',
        attachment_name: 'must-not-persist.txt',
        attachment_data: `data:text/plain;base64,${Buffer.from('no successor').toString('base64')}`,
      },
    });
    assert.equal(response.status, 400);
    assert.equal(response.body.code, 400);
    assert.equal(response.body.reason, 'empty_successor_series');
    assert.match(response.body.error, /successor series.*start date/);
    assert.equal(db.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?')
      .get(seriesId).recurrence_rule, 'FREQ=DAILY');
    assert.equal(db.prepare(`
      SELECT COUNT(*) AS count FROM family_documents
      WHERE original_name = 'must-not-persist.txt'
    `).get().count, 0);
    const entries = await fs.readdir(dir, { withFileTypes: true, recursive: true });
    assert.equal(entries.filter((entry) => entry.isFile()).length, 0);
  } finally {
    if (previousEnabled === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
    else process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = previousEnabled;
    if (previousPath === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_PATH;
    else process.env.DOCUMENT_STORAGE_LOCAL_PATH = previousPath;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('occurrence PUT owns changed assignments reminders and attachment', async (t) => {
  // DIE ZONE GEHOERT IN DEN TEST, nicht an die Maschine: seit #1291 schreibt der
  // Vorkommens-Pfad `remind_at` als UTC-Zeitpunkt, und ohne gesetzte Zone
  // entscheidet `TZ` oder die Systemzone ueber die erwartete Zeile. Ein Offset
  // von 0 wuerde den Fehler ausserdem verstecken, den sie belegt.
  const previousZone = db.prepare('SELECT value FROM sync_config WHERE key = ?')
    .get('household_timezone')?.value;
  db.prepare(`
    INSERT OR REPLACE INTO sync_config (key, value)
    VALUES ('household_timezone', 'Europe/Berlin')
  `).run();
  t.after(() => {
    db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
    if (previousZone !== undefined) {
      db.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?)')
        .run('household_timezone', previousZone);
    }
  });
  const seriesId = insertEvent({
    title: 'Owned route fields',
    start_datetime: '2046-04-01T09:00:00',
    end_datetime: '2046-04-01T10:00:00',
    recurrence_rule: 'FREQ=DAILY',
    created_by: MARIA.id,
  });
  assignEvent(seriesId, MARIA.id);
  db.prepare(`
    INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
    VALUES ('event', ?, '2046-03-31T07:00:00', ?)
  `).run(seriesId, MARIA.id);
  const dataUrl = `data:text/plain;base64,${Buffer.from('occurrence file').toString('base64')}`;

  const response = await call('PUT', `/${seriesId}/occurrences/2046-04-02`, {
    actor: MARIA,
    body: {
      assigned_to: [TOM.id],
      visibility: 'assignees',
      reminder_offsets: [60],
      attachment_data: dataUrl,
      attachment_name: 'occurrence.txt',
    },
  });

  assert.equal(response.status, 200);
  const childId = Number(response.body.data.id);
  assert.equal(response.body.data.assignment_owner_id, childId);
  assert.equal(response.body.data.attachment_owner_id, childId);
  assert.equal(response.body.data.reminder_owner_id, childId);
  assert.deepEqual(db.prepare(`
    SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id
  `).all(childId).map((row) => row.user_id), [TOM.id]);
  const documentId = db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?')
    .get(childId).attachment_document_id;
  assert.ok(documentId);
  assert.equal(db.prepare('SELECT visibility FROM family_documents WHERE id = ?')
    .get(documentId).visibility, 'restricted');
  assert.deepEqual(db.prepare(`
    SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id
  `).all(documentId).map((row) => row.user_id), [TOM.id]);
  assert.deepEqual(db.prepare(`
    SELECT remind_at, created_by FROM reminders
    WHERE entity_type = 'event' AND entity_id = ? ORDER BY created_by
  `).all(childId), [
    // 09:00 Europe/Berlin (Sommerzeit) = 07:00 UTC, eine Stunde Vorlauf = 06:00 UTC.
    { remind_at: '2046-04-02T06:00:00', created_by: MARIA.id },
    { remind_at: '2046-04-02T06:00:00', created_by: TOM.id },
  ]);
});

test('following route copies inherited attachment bytes into an independently owned document', async () => {
  const originalBytes = Buffer.from('independent split attachment');
  const created = await call('POST', '/', {
    actor: MARIA,
    body: {
      title: 'Storage-safe split source',
      start_datetime: '2046-04-20T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
      visibility: 'all',
      assigned_to: [MARIA.id],
      attachment_name: 'split-source.txt',
      attachment_data: `data:text/plain;base64,${originalBytes.toString('base64')}`,
    },
  });
  assert.equal(created.status, 201);
  const seriesId = Number(created.body.data.id);
  const originalDocumentId = Number(created.body.data.attachment_document_id);

  const split = await call('PUT', `/${seriesId}/occurrences/2046-04-21/following`, {
    actor: MARIA,
    body: {
      recurrence_rule: 'FREQ=DAILY',
      visibility: 'assignees',
      assigned_to: [TOM.id],
    },
  });

  assert.equal(split.status, 201);
  const successorId = Number(split.body.data.id);
  const clonedDocumentId = Number(split.body.data.attachment_document_id);
  assert.notEqual(clonedDocumentId, originalDocumentId);
  assert.equal(db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?')
    .get(seriesId).attachment_document_id, originalDocumentId);
  assert.equal(db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?')
    .get(successorId).attachment_document_id, clonedDocumentId);
  const original = db.prepare(`
    SELECT visibility, content_data, storage_backend, storage_key
    FROM family_documents WHERE id = ?
  `).get(originalDocumentId);
  const cloned = db.prepare(`
    SELECT visibility, content_data, storage_backend, storage_key
    FROM family_documents WHERE id = ?
  `).get(clonedDocumentId);
  assert.equal(original.visibility, 'family');
  assert.equal(cloned.visibility, 'restricted');
  assert.deepEqual(Buffer.from(original.content_data), originalBytes);
  assert.deepEqual(Buffer.from(cloned.content_data), originalBytes);
  assert.equal(original.storage_backend, 'local');
  assert.equal(cloned.storage_backend, 'local');
  assert.deepEqual(db.prepare(`
    SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id
  `).all(originalDocumentId).map((row) => Number(row.user_id)), []);
  assert.deepEqual(db.prepare(`
    SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id
  `).all(clonedDocumentId).map((row) => Number(row.user_id)), [TOM.id]);

  db.prepare('DELETE FROM family_documents WHERE id = ?').run(clonedDocumentId);
  assert.equal(db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?')
    .get(successorId).attachment_document_id, null);
  assert.equal(db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?')
    .get(seriesId).attachment_document_id, originalDocumentId);
  assert.deepEqual(Buffer.from(db.prepare('SELECT content_data FROM family_documents WHERE id = ?')
    .get(originalDocumentId).content_data), originalBytes);
});

test('first-slot target detachment clones inherited attachments for every standalone orphan', async () => {
  offerGoogle('family@example.test');
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { deleteDocumentContent, readDocumentContent } = await import(
    '../server/services/document-storage.js'
  );
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuvomi-orphan-clones-'));
  const previousEnabled = process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
  const previousPath = process.env.DOCUMENT_STORAGE_LOCAL_PATH;
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'true';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = dir;
  const originalBytes = Buffer.from('independent orphan attachment');

  try {
    const created = await call('POST', '/', {
      actor: MARIA,
      body: {
        title: 'Outbound orphan source',
        start_datetime: '2054-08-01T09:00:00',
        recurrence_rule: 'FREQ=DAILY',
        visibility: 'private',
        assigned_to: [MARIA.id],
        attachment_name: 'orphan-source.txt',
        attachment_data: `data:text/plain;base64,${originalBytes.toString('base64')}`,
      },
    });
    assert.equal(created.status, 201);
    const seriesId = Number(created.body.data.id);
    const originalDocumentId = Number(created.body.data.attachment_document_id);
    db.prepare("UPDATE family_documents SET visibility = 'private' WHERE id = ?")
      .run(originalDocumentId);

    const familyChild = await call('PUT', `/${seriesId}/occurrences/2054-08-02`, {
      actor: MARIA,
      body: {
        title: 'Family detached child',
        visibility: 'all',
        assigned_to: [MARIA.id],
      },
    });
    const restrictedChild = await call('PUT', `/${seriesId}/occurrences/2054-08-03`, {
      actor: MARIA,
      body: {
        title: 'Restricted detached child',
        visibility: 'assignees',
        assigned_to: [TOM.id],
      },
    });
    assert.equal(familyChild.status, 200);
    assert.equal(restrictedChild.status, 200);

    const conflict = await call('PUT', `/${seriesId}/occurrences/2054-08-01/following`, {
      actor: MARIA,
      body: { target_google_calendar_id: 'family@example.test' },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.orphaned_override_count, 2);

    const detached = await call('PUT', `/${seriesId}/occurrences/2054-08-01/following`, {
      actor: MARIA,
      body: {
        target_google_calendar_id: 'family@example.test',
        confirmed_orphan_count: 2,
      },
    });
    assert.equal(detached.status, 200);

    const familyEvent = db.prepare('SELECT * FROM calendar_events WHERE id = ?')
      .get(familyChild.body.data.id);
    const restrictedEvent = db.prepare('SELECT * FROM calendar_events WHERE id = ?')
      .get(restrictedChild.body.data.id);
    const documentIds = [
      originalDocumentId,
      Number(familyEvent.attachment_document_id),
      Number(restrictedEvent.attachment_document_id),
    ];
    assert.equal(new Set(documentIds).size, 3);
    assert.deepEqual(db.prepare(`
      SELECT id, visibility FROM family_documents
      WHERE id IN (?, ?, ?) ORDER BY id
    `).all(...documentIds).map((row) => ({ ...row })), [
      { id: originalDocumentId, visibility: 'private' },
      { id: Number(familyEvent.attachment_document_id), visibility: 'family' },
      { id: Number(restrictedEvent.attachment_document_id), visibility: 'restricted' },
    ]);
    assert.deepEqual(db.prepare(`
      SELECT user_id FROM family_document_access
      WHERE document_id = ? ORDER BY user_id
    `).all(restrictedEvent.attachment_document_id).map((row) => Number(row.user_id)), [TOM.id]);

    const storedDocuments = documentIds.map((id) => db.prepare(
      'SELECT * FROM family_documents WHERE id = ?'
    ).get(id));
    assert.equal(new Set(storedDocuments.map((document) => document.storage_key)).size, 3);
    for (const document of storedDocuments) {
      const content = await readDocumentContent(db, document);
      assert.deepEqual(content.buffer, originalBytes);
    }

    await deleteDocumentContent(db, storedDocuments[1]);
    db.prepare('DELETE FROM family_documents WHERE id = ?').run(storedDocuments[1].id);
    assert.equal(db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?')
      .get(familyEvent.id).attachment_document_id, null);
    assert.equal(db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?')
      .get(seriesId).attachment_document_id, originalDocumentId);
    assert.equal(db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?')
      .get(restrictedEvent.id).attachment_document_id, restrictedEvent.attachment_document_id);
    for (const document of [storedDocuments[0], storedDocuments[2]]) {
      const content = await readDocumentContent(db, document);
      assert.deepEqual(content.buffer, originalBytes);
    }
  } finally {
    if (previousEnabled === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
    else process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = previousEnabled;
    if (previousPath === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_PATH;
    else process.env.DOCUMENT_STORAGE_LOCAL_PATH = previousPath;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('whole-series target detachment also clones an inherited orphan attachment', async () => {
  offerGoogle('whole-series@example.test');
  const originalBytes = Buffer.from('whole-series orphan attachment');
  const created = await call('POST', '/', {
    actor: MARIA,
    body: {
      title: 'Whole-series orphan source',
      start_datetime: '2055-08-10T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
      assigned_to: [MARIA.id],
      attachment_name: 'whole-series-source.txt',
      attachment_data: `data:text/plain;base64,${originalBytes.toString('base64')}`,
    },
  });
  assert.equal(created.status, 201);
  const seriesId = Number(created.body.data.id);
  const originalDocumentId = Number(created.body.data.attachment_document_id);
  const child = await call('PUT', `/${seriesId}/occurrences/2055-08-11`, {
    actor: MARIA,
    body: { title: 'Whole-series detached child' },
  });
  assert.equal(child.status, 200);

  const response = await call('PUT', `/${seriesId}`, {
    actor: MARIA,
    body: {
      target_google_calendar_id: 'whole-series@example.test',
      confirmed_orphan_count: 1,
    },
  });
  assert.equal(response.status, 200);
  const orphan = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(child.body.data.id);
  assert.equal(orphan.recurrence_parent_id, null);
  assert.notEqual(Number(orphan.attachment_document_id), originalDocumentId);
  assert.deepEqual(Buffer.from(db.prepare(`
    SELECT content_data FROM family_documents WHERE id = ?
  `).get(orphan.attachment_document_id).content_data), originalBytes);
});

test('following orphan-clone rollback removes every staged storage copy', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuvomi-orphan-rollback-'));
  const previousEnabled = process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
  const previousPath = process.env.DOCUMENT_STORAGE_LOCAL_PATH;
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'true';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = dir;

  try {
    const created = await call('POST', '/', {
      actor: MARIA,
      body: {
        title: 'Orphan rollback source',
        start_datetime: '2057-09-01T09:00:00',
        recurrence_rule: 'FREQ=DAILY',
        assigned_to: [MARIA.id],
        attachment_name: 'rollback-source.txt',
        attachment_data: `data:text/plain;base64,${Buffer.from('rollback clones').toString('base64')}`,
      },
    });
    assert.equal(created.status, 201);
    const seriesId = Number(created.body.data.id);
    const child = await call('PUT', `/${seriesId}/occurrences/2057-09-03`, {
      actor: MARIA,
      body: { title: 'Inherited rollback child' },
    });
    assert.equal(child.status, 200);
    db.exec(`
      CREATE TRIGGER fail_second_orphan_document_clone
      BEFORE INSERT ON family_documents
      WHEN NEW.original_name = 'rollback-source.txt'
        AND (SELECT COUNT(*) FROM family_documents
             WHERE original_name = 'rollback-source.txt') >= 2
      BEGIN SELECT RAISE(ABORT, 'orphan document rollback probe'); END;
    `);

    const response = await call('PUT', `/${seriesId}/occurrences/2057-09-02/following`, {
      actor: MARIA,
      body: {
        recurrence_rule: 'FREQ=WEEKLY;BYDAY=SU',
        confirmed_orphan_count: 1,
      },
    });
    assert.equal(response.status, 500);
    const entries = await fs.readdir(dir, { withFileTypes: true, recursive: true });
    assert.equal(entries.filter((entry) => entry.isFile()).length, 1);
    assert.equal(db.prepare(`
      SELECT COUNT(*) AS count FROM family_documents
      WHERE original_name = 'rollback-source.txt'
    `).get().count, 1);
    assert.equal(db.prepare('SELECT recurrence_parent_id FROM calendar_events WHERE id = ?')
      .get(child.body.data.id).recurrence_parent_id, seriesId);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS fail_second_orphan_document_clone;');
    if (previousEnabled === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
    else process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = previousEnabled;
    if (previousPath === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_PATH;
    else process.env.DOCUMENT_STORAGE_LOCAL_PATH = previousPath;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('second clone upload failure keeps the storage response after cleaning the first clone', async () => {
  const driveStorage = await import('../server/services/google-drive-storage.js');
  const configKeys = [
    'document_storage_selected_backend',
    'document_storage_google_drive_refresh_token',
    'document_storage_google_drive_folder_id',
  ];
  const previousConfig = new Map(configKeys.map((key) => [
    key,
    db.prepare('SELECT value FROM sync_config WHERE key = ?').get(key)?.value,
  ]));
  const previousEnv = {
    localEnabled: process.env.DOCUMENT_STORAGE_LOCAL_ENABLED,
    clientId: process.env.GOOGLE_DRIVE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_DRIVE_CLIENT_SECRET,
    redirectUri: process.env.GOOGLE_DRIVE_REDIRECT_URI,
  };
  const uploads = [];
  const deleted = [];

  try {
    process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'false';
    db.prepare(`
      INSERT OR REPLACE INTO sync_config (key, value)
      VALUES ('document_storage_selected_backend', 'local')
    `).run();
    const created = await call('POST', '/', {
      actor: MARIA,
      body: {
        title: 'Second clone storage failure',
        start_datetime: '2058-09-01T09:00:00',
        recurrence_rule: 'FREQ=DAILY',
        assigned_to: [MARIA.id],
        attachment_name: 'second-clone.txt',
        attachment_data: `data:text/plain;base64,${Buffer.from('clone contract').toString('base64')}`,
      },
    });
    assert.equal(created.status, 201);
    const seriesId = Number(created.body.data.id);
    const child = await call('PUT', `/${seriesId}/occurrences/2058-09-03`, {
      actor: MARIA,
      body: { title: 'Inherited orphan for failed upload' },
    });
    assert.equal(child.status, 200);

    process.env.GOOGLE_DRIVE_CLIENT_ID = 'route-drive-client';
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'route-drive-secret';
    process.env.GOOGLE_DRIVE_REDIRECT_URI = 'https://example.test/drive-callback';
    db.exec(`
      INSERT OR REPLACE INTO sync_config (key, value)
      VALUES
        ('document_storage_selected_backend', 'google_drive'),
        ('document_storage_google_drive_refresh_token', 'route-refresh'),
        ('document_storage_google_drive_folder_id', 'documents-folder');
    `);
    driveStorage.__setGoogleApiFactoryForTests({
      createOAuth2: () => ({
        setCredentials() {},
        on() {},
      }),
      createDrive: () => ({
        files: {
          get: async ({ fileId }) => ({
            data: {
              id: fileId,
              name: 'Documents',
              mimeType: 'application/vnd.google-apps.folder',
              trashed: false,
            },
          }),
          create: async () => {
            uploads.push(`attempt-${uploads.length + 1}`);
            if (uploads.length === 2) throw new Error('second clone upload probe');
            return { data: { id: 'first-staged-clone' } };
          },
          delete: async ({ fileId }) => {
            deleted.push(fileId);
            return { data: {} };
          },
        },
      }),
    });

    const response = await call('PUT', `/${seriesId}/occurrences/2058-09-02/following`, {
      actor: MARIA,
      body: {
        recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO',
        confirmed_orphan_count: 1,
      },
    });

    assert.equal(uploads.length, 2);
    assert.deepEqual(deleted, ['first-staged-clone']);
    assert.equal(response.status, 502);
    assert.deepEqual(response.body, {
      error: 'Calendar attachment storage upload failed.',
      code: 502,
      storage_code: 'DOCUMENT_STORAGE_UPLOAD_FAILED',
    });
    assert.equal(db.prepare(`
      SELECT COUNT(*) AS count FROM family_documents
      WHERE original_name = 'second-clone.txt'
    `).get().count, 1);
    assert.equal(db.prepare('SELECT recurrence_parent_id FROM calendar_events WHERE id = ?')
      .get(child.body.data.id).recurrence_parent_id, seriesId);
  } finally {
    driveStorage.__setGoogleApiFactoryForTests();
    db.prepare(`
      DELETE FROM sync_config
      WHERE key IN (
        'document_storage_selected_backend',
        'document_storage_google_drive_refresh_token',
        'document_storage_google_drive_folder_id'
      )
    `).run();
    for (const [key, value] of previousConfig) {
      if (value !== undefined) {
        db.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?)').run(key, value);
      }
    }
    for (const [name, value] of [
      ['DOCUMENT_STORAGE_LOCAL_ENABLED', previousEnv.localEnabled],
      ['GOOGLE_DRIVE_CLIENT_ID', previousEnv.clientId],
      ['GOOGLE_DRIVE_CLIENT_SECRET', previousEnv.clientSecret],
      ['GOOGLE_DRIVE_REDIRECT_URI', previousEnv.redirectUri],
    ]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('occurrence and split responses preserve assignment primary order and projections', async () => {
  db.prepare('UPDATE users SET avatar_color = ? WHERE id = ?').run('#FF9500', TOM.id);
  const cases = [
    ['occurrence', (seriesId) => `/${seriesId}/occurrences/2046-04-11`, 200],
    ['split', (seriesId) => `/${seriesId}/occurrences/2046-04-11/following`, 201],
  ];
  for (const [label, route, status] of cases) {
    const seriesId = insertEvent({
      title: `${label} assignment response`,
      start_datetime: '2046-04-10T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
      created_by: MARIA.id,
      assigned_to: MARIA.id,
    });
    assignEvent(seriesId, MARIA.id);
    const response = await call('PUT', route(seriesId), {
      actor: MARIA,
      body: {
        title: `${label} assigned`,
        assigned_to: [TOM.id, MARIA.id],
        ...(label === 'split' ? { recurrence_rule: 'FREQ=DAILY' } : {}),
      },
    });
    assert.equal(response.status, status, label);
    assert.equal(response.body.data.assigned_to, TOM.id, `${label} primary`);
    assert.equal(response.body.data.assigned_name, 'Tom', `${label} primary name`);
    assert.equal(response.body.data.assigned_color, '#FF9500', `${label} primary color`);
    assert.deepEqual(response.body.data.assigned_users.map((user) => ({
      id: user.id,
      display_name: user.display_name,
      color: user.color,
    })), [
      { id: MARIA.id, display_name: 'Maria', color: '#34C759' },
      { id: TOM.id, display_name: 'Tom', color: '#FF9500' },
    ], `${label} full assignment projection`);
  }
});

test('first-visible following edits preserve off-rule DTSTART and reminder anchors', async () => {
  for (const fixture of [
    {
      label: 'month end',
      start: '2046-01-15T09:00:00',
      end: '2046-01-15T10:00:00',
      recurrenceId: '2046-01-31',
      displayedStart: '2046-01-31T09:00:00',
      displayedEnd: '2046-01-31T10:00:00',
      rule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
    },
    {
      label: 'weekday',
      start: '2046-01-03T09:00:00',
      end: '2046-01-03T10:00:00',
      recurrenceId: '2046-01-08',
      displayedStart: '2046-01-08T09:00:00',
      displayedEnd: '2046-01-08T10:00:00',
      rule: 'FREQ=WEEKLY;BYDAY=MO',
    },
  ]) {
    const seriesId = Number(insertEvent({
      title: `Off-rule ${fixture.label}`,
      start_datetime: fixture.start,
      end_datetime: fixture.end,
      recurrence_rule: fixture.rule,
    }));
    db.prepare(`
      INSERT INTO reminders (entity_type, entity_id, remind_at, created_by)
      VALUES ('event', ?, ?, ?)
    `).run(seriesId, fixture.start.replace('09:00:00', '08:00:00'), ADMIN.id);

    const response = await call(
      'PUT',
      `/${seriesId}/occurrences/${fixture.recurrenceId}/following`,
      { body: {
        start_datetime: fixture.displayedStart,
        end_datetime: fixture.displayedEnd,
        recurrence_rule: fixture.rule,
      } },
    );
    assert.equal(response.status, 200, fixture.label);
    assert.deepEqual({ ...db.prepare(`
      SELECT start_datetime, end_datetime FROM calendar_events WHERE id = ?
    `).get(seriesId) }, {
      start_datetime: fixture.start,
      end_datetime: fixture.end,
    }, `${fixture.label}: persisted anchor`);
    assert.equal(db.prepare(`
      SELECT remind_at FROM reminders WHERE entity_type = 'event' AND entity_id = ?
    `).get(seriesId).remind_at, fixture.start.replace('09:00:00', '08:00:00'),
    `${fixture.label}: reminder anchor`);

    const edited = await call(
      'PUT',
      `/${seriesId}/occurrences/${fixture.recurrenceId}/following`,
      { body: {
        start_datetime: fixture.displayedStart.replace('09:00:00', '11:00:00'),
        end_datetime: fixture.displayedEnd.replace('10:00:00', '12:00:00'),
        recurrence_rule: fixture.rule,
      } },
    );
    assert.equal(edited.status, 200, `${fixture.label}: edited`);
    assert.deepEqual({ ...db.prepare(`
      SELECT start_datetime, end_datetime FROM calendar_events WHERE id = ?
    `).get(seriesId) }, {
      start_datetime: fixture.start.replace('09:00:00', '11:00:00').slice(0, 16),
      end_datetime: fixture.end.replace('10:00:00', '12:00:00').slice(0, 16),
    }, `${fixture.label}: edited anchor delta`);
    assert.equal(db.prepare(`
      SELECT remind_at FROM reminders WHERE entity_type = 'event' AND entity_id = ?
    `).get(seriesId).remind_at, fixture.start.replace('09:00:00', '10:00:00'),
    `${fixture.label}: edited reminder anchor`);
  }
});

test('first-visible following edits preserve submitted all-day and timed representations', async () => {
  for (const fixture of [
    {
      label: 'all-day to timed',
      initialAllDay: 1,
      start: '2046-01-15',
      end: '2046-01-16',
      submittedStart: '2046-01-31T09:30',
      submittedEnd: '2046-02-01T10:45',
      allDay: false,
      expectedStart: '2046-01-15T09:30',
      expectedEnd: '2046-01-16T10:45',
    },
    {
      label: 'timed to all-day',
      initialAllDay: 0,
      start: '2046-01-15T09:00',
      end: '2046-01-15T10:00',
      submittedStart: '2046-01-31',
      submittedEnd: '2046-01-31',
      allDay: true,
      expectedStart: '2046-01-15',
      expectedEnd: '2046-01-15',
    },
  ]) {
    const seriesId = Number(insertEvent({
      title: fixture.label,
      start_datetime: fixture.start,
      end_datetime: fixture.end,
      all_day: fixture.initialAllDay,
      recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
    }));
    const response = await call('PUT', `/${seriesId}/occurrences/2046-01-31/following`, {
      body: {
        start_datetime: fixture.submittedStart,
        end_datetime: fixture.submittedEnd,
        all_day: fixture.allDay,
        recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
      },
    });
    assert.equal(response.status, 200, fixture.label);
    assert.deepEqual({ ...db.prepare(`
      SELECT start_datetime, end_datetime, all_day FROM calendar_events WHERE id = ?
    `).get(seriesId) }, {
      start_datetime: fixture.expectedStart,
      end_datetime: fixture.expectedEnd,
      all_day: fixture.allDay ? 1 : 0,
    }, fixture.label);
  }
});

test('occurrence mutation routes reject schema-invalid values before persistence', async () => {
  const invalidBodies = [
    { title: null },
    { title: '   ' },
    { start_datetime: null },
    { start_datetime: '' },
    { start_datetime: '2046-02-31T09:00' },
    { start_datetime: '2046-06-02T25:00' },
    { start_datetime: '2046-06-02T09:99' },
    { end_datetime: '' },
    { end_datetime: '2046-02-31' },
    { all_day: 'false' },
    { countdown: 1 },
    { assigned_to: 0 },
    { assigned_to: '3' },
    { assigned_to: [TOM.id, TOM.id] },
    { assigned_to: [999999] },
    { reminder_offsets: [30, 30] },
  ];
  for (const suffix of ['', '/following']) {
    for (const body of invalidBodies) {
      const seriesId = Number(insertEvent({
        title: 'Strict occurrence input',
        start_datetime: '2046-06-01T09:00:00',
        end_datetime: '2046-06-01T10:00:00',
        recurrence_rule: 'FREQ=DAILY',
      }));
      const response = await call('PUT', `/${seriesId}/occurrences/2046-06-02${suffix}`, {
        body,
      });
      assert.equal(response.status, 400, `${suffix || '/only'} ${JSON.stringify(body)}`);
      // Englisch fuer API-Clients, ohne eigenen Fall: das Formular laesst keinen
      // dieser Werte durch, die App sagt ihren allgemeinen Satz (#1909). Seit
      // #2810 antwortet das Schema die Formfehler mit `reason: validation`.
      assert.doesNotMatch(response.body.error, /[äöüß]|Gib |Wähle/);
      assert.ok([undefined, 'validation'].includes(response.body.reason), JSON.stringify(body));
      assert.equal(db.prepare(`
        SELECT COUNT(*) AS count FROM calendar_events WHERE recurrence_parent_id = ?
      `).get(seriesId).count, 0);
    }
  }
});

test('a partial occurrence move cannot persist an inverted interval or disappear from reads', async () => {
  const seriesId = Number(insertEvent({
    title: 'Interval guard',
    start_datetime: '2046-07-01T09:00:00',
    end_datetime: '2046-07-01T10:00:00',
    recurrence_rule: 'FREQ=DAILY',
  }));
  const response = await call('PUT', `/${seriesId}/occurrences/2046-07-02`, {
    body: { start_datetime: '2046-07-03T11:00:00' },
  });
  assert.equal(response.status, 400);
  assert.equal(db.prepare(`
    SELECT COUNT(*) AS count FROM calendar_events WHERE recurrence_parent_id = ?
  `).get(seriesId).count, 0);

  const range = await call('GET', '/?from=2046-07-02&to=2046-07-02');
  assert.ok(range.body.data.some((event) => Number(event.series_id) === seriesId
    && event.recurrence_id === '2046-07-02T09:00:00'));
});

test('DELETE occurrence scopes keep only-this suppression and truncate following state', async () => {
  const onlyId = insertEvent({
    title: 'Delete only',
    start_datetime: '2046-05-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  await call('PUT', `/${onlyId}/occurrences/2046-05-02`, { body: { title: 'Edited only' } });
  const only = await call('DELETE', `/${onlyId}/occurrences/2046-05-02`);
  assert.equal(only.status, 204);
  assert.equal(db.prepare(
    'SELECT COUNT(*) AS count FROM calendar_events WHERE recurrence_parent_id = ?'
  ).get(onlyId).count, 0);
  assert.equal(db.prepare(`
    SELECT COUNT(*) AS count FROM calendar_event_exceptions
    WHERE event_id = ? AND exception_date = '2046-05-02T09:00:00'
  `).get(onlyId).count, 1);

  const followingId = insertEvent({
    title: 'Delete following',
    start_datetime: '2046-06-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  for (const recurrenceId of ['2046-06-02', '2046-06-03']) {
    await call('PUT', `/${followingId}/occurrences/${recurrenceId}`, {
      body: { title: `Edited ${recurrenceId}` },
    });
  }
  const following = await call('DELETE', `/${followingId}/occurrences/2046-06-03/following`);
  assert.equal(following.status, 204);
  assert.equal(db.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?')
    .get(followingId).recurrence_rule, 'FREQ=DAILY;UNTIL=20460602');
  assert.deepEqual(db.prepare(`
    SELECT recurrence_id FROM calendar_events
    WHERE recurrence_parent_id = ? ORDER BY recurrence_id
  `).all(followingId).map((row) => row.recurrence_id), ['2046-06-02T09:00:00']);
});

test('following delete from the first slot and whole-series delete cascade linked state', async () => {
  const firstId = insertEvent({
    title: 'Delete from first',
    start_datetime: '2046-07-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  await call('PUT', `/${firstId}/occurrences/2046-07-02`, { body: { title: 'Child' } });
  const first = await call('DELETE', `/${firstId}/occurrences/2046-07-01/following`);
  assert.equal(first.status, 204);
  assert.equal(db.prepare('SELECT 1 FROM calendar_events WHERE id = ?').get(firstId), undefined);

  const wholeId = insertEvent({
    title: 'Delete whole',
    start_datetime: '2046-08-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  const child = await call('PUT', `/${wholeId}/occurrences/2046-08-02`, {
    body: { title: 'Whole child', reminder_offsets: [60] },
  });
  const childId = Number(child.body.data.id);
  assert.equal((await call('DELETE', `/${wholeId}`)).status, 204);
  assert.equal(db.prepare('SELECT 1 FROM calendar_events WHERE id = ?').get(childId), undefined);
  assert.equal(db.prepare(`
    SELECT COUNT(*) AS count FROM reminders
    WHERE entity_type = 'event' AND entity_id IN (?, ?)
  `).get(wholeId, childId).count, 0);
});

test('PUT occurrence following creates a successor and reparents future replacements', async () => {
  const seriesId = insertEvent({
    title: 'Split old',
    start_datetime: '2046-09-01T09:00:00',
    end_datetime: '2046-09-01T10:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  await call('PUT', `/${seriesId}/occurrences/2046-09-02`, { body: { title: 'Split new' } });
  await call('PUT', `/${seriesId}/occurrences/2046-09-03`, { body: { description: 'Future note' } });

  const split = await call('PUT', `/${seriesId}/occurrences/2046-09-02/following`, {
    body: {
      title: 'Split new',
      start_datetime: '2046-09-02T09:00:00',
      end_datetime: '2046-09-02T10:00:00',
      recurrence_rule: 'FREQ=DAILY',
    },
  });

  assert.equal(split.status, 201);
  const successorId = Number(split.body.data.id);
  assert.equal(db.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?')
    .get(seriesId).recurrence_rule, 'FREQ=DAILY;UNTIL=20460901');
  assert.equal(db.prepare(`
    SELECT recurrence_parent_id FROM calendar_events WHERE recurrence_id = '2046-09-03T09:00:00'
  `).get().recurrence_parent_id, successorId);
  assert.equal(db.prepare(`
    SELECT COUNT(*) AS count FROM calendar_events
    WHERE recurrence_parent_id = ? AND recurrence_id = '2046-09-02T09:00:00'
  `).get(successorId).count, 0);
});

test('whole-series rule update requires the exact orphan count and detaches confirmed rows', async () => {
  const seriesId = insertEvent({
    title: 'Orphan route',
    start_datetime: '2046-10-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  await call('PUT', `/${seriesId}/occurrences/2046-10-02`, {
    body: { title: 'Orphaned Friday' },
  });
  await call('PUT', `/${seriesId}/occurrences/2046-10-08`, {
    body: { title: 'Still Thursday' },
  });
  db.prepare(`
    INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)
  `).run(seriesId, '2046-10-04');

  const first = await call('PUT', `/${seriesId}`, {
    body: { recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO' },
  });
  assert.equal(first.status, 409);
  assert.deepEqual(first.body, {
    error: 'This change needs a current confirmation of the affected occurrence overrides (confirmed_orphan_count).',
    code: 409,
    conflict: 'calendar_override_orphans',
    orphaned_override_count: 1,
  });

  const stale = await call('PUT', `/${seriesId}`, {
    body: {
      recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO',
      confirmed_orphan_count: 0,
    },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.orphaned_override_count, 1);
  assert.equal(db.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?')
    .get(seriesId).recurrence_rule, 'FREQ=DAILY');

  const confirmed = await call('PUT', `/${seriesId}`, {
    body: {
      recurrence_rule: 'FREQ=WEEKLY;BYDAY=MO',
      confirmed_orphan_count: 1,
    },
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.data.recurrence_rule, 'FREQ=WEEKLY;BYDAY=MO');
  assert.equal(db.prepare(`
    SELECT recurrence_parent_id FROM calendar_events WHERE title = 'Orphaned Friday'
  `).get().recurrence_parent_id, null);
  assert.equal(db.prepare(`
    SELECT recurrence_parent_id FROM calendar_events WHERE title = 'Still Thursday'
  `).get().recurrence_parent_id, seriesId);
  assert.deepEqual(db.prepare(`
    SELECT exception_date FROM calendar_event_exceptions
    WHERE event_id = ? ORDER BY exception_date
  `).all(seriesId).map((row) => row.exception_date), [
    '2046-10-02T09:00:00',
    '2046-10-04',
    '2046-10-08T09:00:00',
  ]);
});

test('visible non-owner keeps generic whole-series edit and delete authorization after children exist', async () => {
  const seriesId = insertEvent({
    title: 'Shared non-owner series',
    start_datetime: '2046-10-12T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    created_by: MARIA.id,
    visibility: 'all',
  });
  const beforeChild = await call('PUT', `/${seriesId}`, {
    actor: TOM,
    body: { title: 'Shared non-owner before child' },
  });
  assert.equal(beforeChild.status, 200);

  const childId = insertEvent({
    title: 'Shared non-owner occurrence',
    start_datetime: '2046-10-13T09:00:00',
    recurrence_parent_id: seriesId,
    recurrence_id: '2046-10-13',
    overridden_fields: '["title"]',
    created_by: MARIA.id,
  });
  const afterChild = await call('PUT', `/${seriesId}`, {
    actor: TOM,
    body: { title: 'Shared non-owner after child' },
  });
  assert.equal(afterChild.status, 200);
  assert.equal(afterChild.body.data.title, 'Shared non-owner after child');
  assert.equal(afterChild.body.data.series_id, seriesId);
  assert.equal(afterChild.body.data.recurrence_id, '2046-10-12T09:00:00');
  assert.equal(afterChild.body.data.is_local_recurring_series, true);
  assert.equal(afterChild.body.data.can_override_occurrence, true);
  assert.equal(db.prepare('SELECT title FROM calendar_events WHERE id = ?').get(childId).title,
    'Shared non-owner occurrence');

  const deleted = await call('DELETE', `/${seriesId}`, { actor: TOM });
  assert.equal(deleted.status, 204);
  assert.equal(db.prepare(`
    SELECT COUNT(*) AS count FROM calendar_events WHERE id = ? OR recurrence_parent_id = ?
  `).get(seriesId, seriesId).count, 0);
});

test('setting an Outlook owner with an unpushable target preserves linked occurrence editing', async () => {
  for (const selection of [{ enabled: 0, canEdit: 1 }, { enabled: 1, canEdit: 0 }, null]) {
    const accountId = db.prepare(`INSERT INTO outlook_accounts
      (name, access_token, refresh_token, auto_sync_calendar_id)
      VALUES ('Inactive target edit guard', 'token', 'refresh', 'inactive-target')`).run().lastInsertRowid;
    if (selection) db.prepare(`INSERT INTO outlook_calendar_selection
      (account_id, calendar_id, calendar_name, enabled, can_edit)
      VALUES (?, 'inactive-target', 'Inactive target', ?, ?)`)
      .run(accountId, selection.enabled, selection.canEdit);
    const seriesId = insertEvent({
      title: 'Inactive target series', start_datetime: '2046-10-01T09:00:00',
      recurrence_rule: 'FREQ=DAILY', visibility: 'all',
    });
    const created = await call('PUT', `/${seriesId}/occurrences/2046-10-02`, {
      body: { title: 'Linked before owner change' },
    });
    assert.equal(created.status, 200);
    const accountUpdated = await call('PUT', `/outlook/accounts/${accountId}`, {
      body: { ownerUserId: MARIA.id },
    });
    assert.equal(accountUpdated.status, 200);
    const read = await call('GET', `/${seriesId}`);
    assert.equal(read.body.data.can_override_occurrence, true);
    assert.equal(read.body.data.can_detach_occurrence, false);
    const editedSeries = await call('PUT', `/${seriesId}`, { body: { title: 'Series still editable' } });
    assert.equal(editedSeries.status, 200);
    const editedChild = await call('PUT', `/${seriesId}/occurrences/2046-10-02`, {
      body: { title: 'Linked after owner change' },
    });
    assert.equal(editedChild.status, 200);
    assert.equal(editedChild.body.data.series_id, seriesId);
    assert.equal(db.prepare('SELECT recurrence_parent_id FROM calendar_events WHERE id = ?')
      .get(editedChild.body.data.id).recurrence_parent_id, seriesId);
    assert.equal(editedChild.body.data.can_override_occurrence, true);
    assert.equal(editedChild.body.data.can_detach_occurrence, false);
    db.prepare('DELETE FROM outlook_accounts WHERE id = ?').run(accountId);
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(seriesId);
  }
});

test('whole-series Outlook auto-sync visibility and assignment transitions require exact detach confirmation', async () => {
  const accountId = db.prepare(`
    INSERT INTO outlook_accounts
      (name, access_token, refresh_token, needs_reauth, auto_sync_calendar_id, owner_user_id)
    VALUES ('Configured reauth target', 'token', 'refresh', 1, 'configured-cal', ?)
  `).run(TOM.id).lastInsertRowid;
  db.prepare(`INSERT INTO outlook_calendar_selection
    (account_id, calendar_id, calendar_name, can_edit, enabled)
    VALUES (?, 'configured-cal', 'Configured', 1, 1)`).run(accountId);

  const privateMasterId = insertEvent({
    title: 'Private transition',
    start_datetime: '2046-10-20T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    created_by: ADMIN.id,
    visibility: 'private',
  });
  const privateChildId = insertEvent({
    title: 'Private transition occurrence',
    start_datetime: '2046-10-21T09:00:00',
    recurrence_parent_id: privateMasterId,
    recurrence_id: '2046-10-21',
    overridden_fields: '["title"]',
  });

  const visibilityConflict = await call('PUT', `/${privateMasterId}`, {
    actor: ADMIN,
    body: { visibility: 'all' },
  });
  assert.equal(visibilityConflict.status, 409);
  assert.equal(visibilityConflict.body.orphaned_override_count, 1);
  assert.equal(db.prepare('SELECT visibility FROM calendar_events WHERE id = ?')
    .get(privateMasterId).visibility, 'private');

  const visibilityConfirmed = await call('PUT', `/${privateMasterId}`, {
    actor: ADMIN,
    body: { visibility: 'all', confirmed_orphan_count: 1 },
  });
  assert.equal(visibilityConfirmed.status, 200);
  assert.equal(db.prepare('SELECT recurrence_parent_id FROM calendar_events WHERE id = ?')
    .get(privateChildId).recurrence_parent_id, null);

  const assigneeMasterId = insertEvent({
    title: 'Assignee transition',
    start_datetime: '2046-10-25T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
    created_by: ADMIN.id,
    visibility: 'assignees',
  });
  assignEvent(assigneeMasterId, ADMIN.id);
  const assigneeChildId = insertEvent({
    title: 'Assignee transition occurrence',
    start_datetime: '2046-10-26T09:00:00',
    recurrence_parent_id: assigneeMasterId,
    recurrence_id: '2046-10-26',
    overridden_fields: '["title"]',
  });

  const assignmentConflict = await call('PUT', `/${assigneeMasterId}`, {
    actor: ADMIN,
    body: { assigned_to: [TOM.id] },
  });
  assert.equal(assignmentConflict.status, 409);
  assert.equal(assignmentConflict.body.orphaned_override_count, 1);
  assert.deepEqual(db.prepare(
    'SELECT user_id FROM event_assignments WHERE event_id = ? ORDER BY user_id'
  ).all(assigneeMasterId).map((row) => row.user_id), [ADMIN.id]);

  const assignmentConfirmed = await call('PUT', `/${assigneeMasterId}`, {
    actor: ADMIN,
    body: { assigned_to: [TOM.id], confirmed_orphan_count: 1 },
  });
  assert.equal(assignmentConfirmed.status, 200);
  assert.equal(db.prepare('SELECT recurrence_parent_id FROM calendar_events WHERE id = ?')
    .get(assigneeChildId).recurrence_parent_id, null);

  db.prepare('DELETE FROM outlook_accounts WHERE id = ?').run(accountId);
});

test('whole-series stale orphan confirmation is rejected after the count reaches zero', async () => {
  const seriesId = insertEvent({
    title: 'Zero orphan retry',
    start_datetime: '2046-10-10T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  await call('PUT', `/${seriesId}/occurrences/2046-10-11`, {
    body: { title: 'Temporary override' },
  });
  await call('PUT', `/${seriesId}/occurrences/2046-10-11`, {
    body: { title: 'Zero orphan retry' },
  });

  const response = await call('PUT', `/${seriesId}`, {
    body: {
      recurrence_rule: 'FREQ=WEEKLY;BYDAY=WE',
      confirmed_orphan_count: 1,
    },
  });
  assert.deepEqual(response, {
    status: 409,
    body: {
      error: 'This change needs a current confirmation of the affected occurrence overrides (confirmed_orphan_count).',
      code: 409,
      conflict: 'calendar_override_orphans',
      orphaned_override_count: 0,
    },
  });
  assert.equal(db.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?')
    .get(seriesId).recurrence_rule, 'FREQ=DAILY');
});

test('first-slot following update returns and accepts the exact orphan confirmation', async () => {
  const seriesId = insertEvent({
    title: 'First following confirmation',
    start_datetime: '2046-10-16T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  await call('PUT', `/${seriesId}/occurrences/2046-10-17`, {
    body: { title: 'Child to detach' },
  });
  const route = `/${seriesId}/occurrences/2046-10-16/following`;
  const body = { recurrence_rule: 'FREQ=WEEKLY;BYDAY=TU' };

  const first = await call('PUT', route, { body });
  assert.deepEqual(first, {
    status: 409,
    body: {
      error: 'This change needs a current confirmation of the affected occurrence overrides (confirmed_orphan_count).',
      code: 409,
      conflict: 'calendar_override_orphans',
      orphaned_override_count: 1,
    },
  });
  const invalid = await call('PUT', route, {
    body: { ...body, confirmed_orphan_count: '1' },
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.code, 400);

  const confirmed = await call('PUT', route, {
    body: { ...body, confirmed_orphan_count: 1 },
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.data.recurrence_rule, body.recurrence_rule);
  assert.equal(db.prepare(`
    SELECT recurrence_parent_id FROM calendar_events WHERE title = 'Child to detach'
  `).get().recurrence_parent_id, null);
});

test('whole-series outbound transition confirms detachment before setting the target', async () => {
  offerGoogle('family@test');
  const seriesId = insertEvent({
    title: 'Outbound detach route',
    start_datetime: '2046-11-01T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  await call('PUT', `/${seriesId}/occurrences/2046-11-02`, {
    body: { title: 'Outbound edited occurrence' },
  });

  const first = await call('PUT', `/${seriesId}`, {
    body: { target_google_calendar_id: 'family@test' },
  });
  assert.equal(first.status, 409);
  assert.equal(first.body.orphaned_override_count, 1);
  assert.equal(db.prepare('SELECT target_google_calendar_id FROM calendar_events WHERE id = ?')
    .get(seriesId).target_google_calendar_id, null);

  const confirmed = await call('PUT', `/${seriesId}`, {
    body: {
      target_google_calendar_id: 'family@test',
      confirmed_orphan_count: 1,
    },
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.data.target_google_calendar_id, 'family@test');
  assert.equal(db.prepare(`
    SELECT recurrence_parent_id FROM calendar_events
    WHERE title = 'Outbound edited occurrence'
  `).get().recurrence_parent_id, null);
});

test('following route validates and persists a selected target with exact future-child detachment', async () => {
  offerGoogle('family@test');
  const seriesId = insertEvent({
    title: 'Following target route',
    start_datetime: '2046-11-10T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  await call('PUT', `/${seriesId}/occurrences/2046-11-11`, {
    body: { title: 'Selected successor' },
  });
  const future = await call('PUT', `/${seriesId}/occurrences/2046-11-12`, {
    body: { title: 'Future detached child' },
  });
  const path = `/${seriesId}/occurrences/2046-11-11/following`;
  const body = { target_google_calendar_id: 'family@test' };

  const conflict = await call('PUT', path, { body });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.orphaned_override_count, 1);
  const confirmed = await call('PUT', path, {
    body: { ...body, confirmed_orphan_count: 1 },
  });
  assert.equal(confirmed.status, 201);
  assert.equal(confirmed.body.data.target_google_calendar_id, 'family@test');
  assert.equal(db.prepare('SELECT target_google_calendar_id FROM calendar_events WHERE id = ?')
    .get(seriesId).target_google_calendar_id, null);
  assert.equal(db.prepare('SELECT recurrence_parent_id FROM calendar_events WHERE id = ?')
    .get(future.body.data.id).recurrence_parent_id, null);
});

test('first-slot following target selection delegates through exact detachment confirmation', async () => {
  db.prepare(`INSERT OR IGNORE INTO outlook_accounts (id, name, ms_user_id, email, access_token, refresh_token)
    VALUES (9, 'Nine', 'ms-user-9', 'nine@example.test', 'tok', 'ref')`).run();
  db.prepare(`INSERT OR IGNORE INTO outlook_calendar_selection (account_id, calendar_id, calendar_name, can_edit, enabled)
    VALUES (9, 'calendar-9', 'Nine', 1, 1)`).run();
  const seriesId = insertEvent({
    title: 'First target delegation',
    start_datetime: '2046-11-15T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  const future = await call('PUT', `/${seriesId}/occurrences/2046-11-16`, {
    body: { title: 'First target detached child' },
  });
  const path = `/${seriesId}/occurrences/2046-11-15/following`;

  const conflict = await call('PUT', path, {
    body: { target_outlook_account_id: 9, target_outlook_calendar_id: 'calendar-9' },
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.orphaned_override_count, 1);
  const confirmed = await call('PUT', path, {
    body: {
      target_outlook_account_id: 9,
      target_outlook_calendar_id: 'calendar-9',
      confirmed_orphan_count: 1,
    },
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.data.id, seriesId);
  assert.equal(confirmed.body.data.target_outlook_account_id, 9);
  assert.equal(confirmed.body.data.target_outlook_calendar_id, 'calendar-9');
  assert.equal(db.prepare('SELECT recurrence_parent_id FROM calendar_events WHERE id = ?')
    .get(future.body.data.id).recurrence_parent_id, null);
});

test('following route accepts explicit target clear and rejects malformed provider pairs before splitting', async () => {
  const cases = [
    { target_google_calendar_id: 'x'.repeat(2049) },
    { target_caldav_account_id: 7 },
    { target_outlook_account_id: 8 },
  ];
  for (const body of cases) {
    const seriesId = insertEvent({
      title: 'Invalid target split',
      start_datetime: '2046-11-20T09:00:00',
      recurrence_rule: 'FREQ=DAILY',
    });
    const response = await call('PUT', `/${seriesId}/occurrences/2046-11-21/following`, { body });
    assert.equal(response.status, 400);
    assert.equal(db.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?')
      .get(seriesId).recurrence_rule, 'FREQ=DAILY');
  }

  const clearSeriesId = insertEvent({
    title: 'Explicit local successor',
    start_datetime: '2046-11-25T09:00:00',
    recurrence_rule: 'FREQ=DAILY',
  });
  const cleared = await call('PUT', `/${clearSeriesId}/occurrences/2046-11-26/following`, {
    body: {
      target_google_calendar_id: null,
      target_caldav_account_id: null,
      target_caldav_calendar_url: null,
      target_outlook_account_id: null,
      target_outlook_calendar_id: null,
    },
  });
  assert.equal(cleared.status, 201);
  for (const field of [
    'target_google_calendar_id',
    'target_caldav_account_id',
    'target_caldav_calendar_url',
    'target_outlook_account_id',
    'target_outlook_calendar_id',
  ]) assert.equal(cleared.body.data[field], null, `${field} was not cleared`);
});

// ════════════════════════════════════════════════════════════════════════════════
// DELETE /:id
// ════════════════════════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════════════════════════
// Schreibrechte folgen der Sichtbarkeit (GHSA-fmrw-mmjw-5v9c)
// ════════════════════════════════════════════════════════════════════════════════
// PUT und DELETE luden den Termin nur per ID. Ein Mitglied konnte einen fremden
// privaten Termin umschreiben (die Antwort trug die Beschreibung, die GET ihm
// verweigert), per visibility='all' dauerhaft sichtbar machen oder loeschen.
// Die Antwort ist 404 wie bei GET und bei den Aufgaben - kein 403, das die
// Existenz verriete. Kein Admin-Bypass (#474).

test('PUT /:id — fremder privater Termin: 404, nichts geaendert, nichts geleakt', async () => {
  const id = insertEvent({ title: 'Therapie', start_datetime: '2035-09-01T09:00', created_by: TOM.id, visibility: 'private' });
  db.prepare('UPDATE calendar_events SET description = ? WHERE id = ?').run('GEHEIM-BESCHREIBUNG', id);

  const put = await call('PUT', `/${id}`, { actor: MARIA, body: { title: 'Von Maria', start_datetime: '2035-09-01T09:00' } });
  assert.equal(put.status, 404, `erwartet 404, bekommen ${put.status}`);
  assert.equal(JSON.stringify(put.body).includes('GEHEIM-BESCHREIBUNG'), false, 'die Antwort darf nichts vom Termin tragen');

  // Sichtbarmachen als Angriffskette: erst PUT visibility=all, dann GET.
  const unhide = await call('PUT', `/${id}`, { actor: MARIA, body: { title: 'x', start_datetime: '2035-09-01T09:00', visibility: 'all' } });
  assert.equal(unhide.status, 404);
  const get = await call('GET', `/${id}`, { actor: MARIA });
  assert.equal(get.status, 404, 'nach dem Versuch bleibt der Termin verborgen');

  const row = db.prepare('SELECT title, visibility FROM calendar_events WHERE id = ?').get(id);
  assert.deepEqual(row, { title: 'Therapie', visibility: 'private' }, 'die Zeile ist unveraendert');

  // Kein Admin-Bypass: dieselbe Antwort fuer den Admin.
  const admin = await call('PUT', `/${id}`, { actor: ADMIN, body: { title: 'Admin', start_datetime: '2035-09-01T09:00' } });
  assert.equal(admin.status, 404);

  // Die Erstellerin selbst darf weiter.
  const own = await call('PUT', `/${id}`, { actor: TOM, body: { title: 'Therapie (neu)', start_datetime: '2035-09-01T09:00' } });
  assert.equal(own.status, 200);
});

test('DELETE /:id — fremder privater Termin: 404, Zeile bleibt', async () => {
  const id = insertEvent({ title: 'Ueberraschung', start_datetime: '2035-09-02T09:00', created_by: TOM.id, visibility: 'private' });
  const del = await call('DELETE', `/${id}`, { actor: MARIA });
  assert.equal(del.status, 404, `erwartet 404, bekommen ${del.status}`);
  const admin = await call('DELETE', `/${id}`, { actor: ADMIN });
  assert.equal(admin.status, 404, 'kein Admin-Bypass');
  assert.ok(db.prepare('SELECT 1 FROM calendar_events WHERE id = ?').get(id), 'der Termin existiert noch');
  const own = await call('DELETE', `/${id}`, { actor: TOM });
  assert.equal(own.status, 204);
});

test('PUT/DELETE /:id — assignees: nur Zugewiesene und Ersteller, wie bei GET', async () => {
  const id = insertEvent({ title: 'Nur-Zugewiesene', start_datetime: '2035-09-03T09:00', created_by: TOM.id, visibility: 'assignees' });
  const before = await call('PUT', `/${id}`, { actor: MARIA, body: { title: 'x', start_datetime: '2035-09-03T09:00' } });
  assert.equal(before.status, 404, 'ohne Zuweisung unsichtbar');
  assignEvent(id, MARIA.id);
  const after = await call('PUT', `/${id}`, { actor: MARIA, body: { title: 'Von Maria', start_datetime: '2035-09-03T09:00' } });
  assert.equal(after.status, 200, 'als Zugewiesene darf sie aendern');
  const del = await call('DELETE', `/${id}`, { actor: MARIA });
  assert.equal(del.status, 204, 'und loeschen');
});

test('DELETE /:id — 404 + 204', async () => {
  assert.equal((await call('DELETE', '/9999999')).status, 404);
  const id = insertEvent({ title: 'TO-DELETE', start_datetime: '2043-01-01T09:00' });
  assert.equal((await call('DELETE', `/${id}`)).status, 204);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE id=?').get(id).n, 0);
});

test('POST / — der gespeicherte Start bleibt stehen, das erste Vorkommen ist der Monatsletzte (#960)', async () => {
  // GEPRUEFT WIRD UEBER DIE EXPANSION, NICHT UEBER DIE SPALTE. Dass der Server
  // das Datum in Ruhe laesst, ist nur die halbe Zusage - die andere ist, dass
  // trotzdem der 31. der erste Termin ist. Beides steht deshalb in EINEM Test:
  // wuerde die Route wieder anfangen zu ziehen, faellt die erste Zusage; ginge
  // die Expansion verloren, die zweite.
  const r = await call('POST', '/', {
    body: {
      title: 'SERIE-MONATSLETZTER', start_datetime: '2026-01-15T09:00', end_datetime: '2026-01-15T11:00',
      recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1',
    },
  });
  assert.equal(r.status, 201);
  assert.match(r.body.data.start_datetime, /^2026-01-15/,
    `der Server aendert das eingegebene Datum nicht: ${r.body.data.start_datetime}`);
  assert.match(r.body.data.end_datetime, /^2026-01-15T11:00/, 'und das Ende ebensowenig');

  const fenster = await call('GET', '/?from=2026-01-01&to=2026-04-30');
  const tage = fenster.body.data
    .filter((e) => e.title === 'SERIE-MONATSLETZTER')
    .map((e) => e.start_datetime.slice(0, 10));
  assert.deepEqual(tage, ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'],
    `der 15. ist kein Vorkommen der Regel: ${tage.join(', ')}`);
});

test('POST / — eine Regel ohne jedes Vorkommen wird abgelehnt', async () => {
  // FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260120 ab dem 15. Januar: der erste
  // Monatsletzte liegt hinter dem UNTIL. Gespeichert waere das ein Termin, den
  // niemand je zu sehen bekaeme - eine leere Serie, kein Termin am 15.
  const r = await call('POST', '/', {
    body: {
      title: 'Nie', start_datetime: '2026-01-15T09:00',
      recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260120',
    },
  });
  assert.equal(r.status, 400, `erwartet 400, bekommen ${r.status}`);
});

test('PUT / — die Regel nachtraeglich ankreuzen verschiebt den Termin nicht (#960)', async () => {
  // Der Server hat den Serienstart einmal beim Speichern auf die Regel gezogen.
  // Das ist zurueckgenommen: `start_datetime` haengt an der Erinnerung, am
  // optimistischen Render und am Ende des Termins, und keine dieser Stellen
  // erfaehrt von einer Verschiebung, die erst in der Route passiert.
  const angelegt = await call('POST', '/', {
    body: { title: 'SERIE-NACHTRAEGLICH', start_datetime: '2026-01-15T09:00', end_datetime: '2026-01-15T11:00' },
  });
  assert.equal(angelegt.status, 201);

  const bearbeitet = await call('PUT', `/${angelegt.body.data.id}`, {
    body: { recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1' },
  });
  assert.equal(bearbeitet.status, 200);
  assert.match(bearbeitet.body.data.start_datetime, /^2026-01-15/,
    `der Start bleibt, wo er stand: ${bearbeitet.body.data.start_datetime}`);
  assert.match(bearbeitet.body.data.end_datetime, /^2026-01-15T11:00/, 'das Ende ebenso');

  const fenster = await call('GET', '/?from=2026-01-01&to=2026-02-28');
  const tage = fenster.body.data
    .filter((e) => e.title === 'SERIE-NACHTRAEGLICH')
    .map((e) => e.start_datetime.slice(0, 10));
  assert.deepEqual(tage, ['2026-01-31', '2026-02-28'], `bekommen: ${tage.join(', ')}`);
});

test('PUT / — an einer vorher schon leeren Serie laesst sich der Titel aendern', async () => {
  // DIE PRAESENZ EINES FELDES IST KEINE AENDERUNG. Das Formular schickt bei
  // jedem Speichern `start_datetime` UND `recurrence_rule` mit, auch wenn nur
  // der Titel angefasst wurde. Wer danach fragt, ob das Feld dabei war, bekommt
  // immer ja - und der Guard unten wuerde jede Bearbeitung dieses Datensatzes
  // mit 400 abweisen. Verglichen werden deshalb die WERTE.
  const angelegt = await call('POST', '/', {
    body: { title: 'Leere Serie', start_datetime: '2026-01-15T09:00' },
  });
  const id = angelegt.body.data.id;
  // Am Guard vorbei in die Zeile schreiben, wie es der Sync tut.
  db.prepare('UPDATE calendar_events SET recurrence_rule = ? WHERE id = ?')
    .run('FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260120', id);

  const nurTitel = await call('PUT', `/${id}`, {
    body: { title: 'Neuer Titel', start_datetime: '2026-01-15T09:00', recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260120' },
  });
  assert.equal(nurTitel.status, 200, `ein Titel-Edit darf nicht scheitern, bekommen ${nurTitel.status}`);
  assert.equal(nurTitel.body.data.title, 'Neuer Titel');

  // Wer die Serie WIRKLICH anfasst und sie damit leer macht, bekommt weiter 400.
  const leerGemacht = await call('PUT', `/${id}`, {
    body: { recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260118' },
  });
  assert.equal(leerGemacht.status, 400, `erwartet 400, bekommen ${leerGemacht.status}`);
});

test('PUT / — ein Titel-Edit laesst eine eingelesene Serie in Ruhe (#756)', async () => {
  // Eine aus einem Fremdkalender eingelesene Serie darf einen absichtlich
  // unsynchronisierten Start haben. Er bleibt in jedem Fall stehen.
  const angelegt = await call('POST', '/', {
    body: { title: 'Fremd', start_datetime: '2026-01-15T09:00', end_datetime: '2026-01-15T10:00' },
  });
  const id = angelegt.body.data.id;
  db.prepare('UPDATE calendar_events SET recurrence_rule = ? WHERE id = ?')
    .run('FREQ=MONTHLY;BYMONTHDAY=-1', id);

  const nurTitel = await call('PUT', `/${id}`, { body: { title: 'Neuer Titel' } });
  assert.equal(nurTitel.status, 200);
  assert.match(nurTitel.body.data.start_datetime, /^2026-01-15/,
    `der Start darf sich nicht bewegen: ${nurTitel.body.data.start_datetime}`);
});

test('PUT / — die Wiederholung abschalten wird nicht gegen die alte Regel geprueft', async () => {
  // `recurrence_rule` steht als einziges der Serienfelder NICHT unter COALESCE:
  // `null` loescht die Regel. Wurde der Guard trotzdem gegen die gespeicherte
  // Regel gerechnet, wies er das Abschalten mit 400 ab - fuer eine Serie, die
  // es nach dem Speichern gar nicht mehr gibt.
  const angelegt = await call('POST', '/', {
    body: { title: 'Abschalten', start_datetime: '2026-01-15T09:00' },
  });
  const id = angelegt.body.data.id;
  db.prepare('UPDATE calendar_events SET recurrence_rule = ? WHERE id = ?')
    .run('FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260120', id);

  const aus = await call('PUT', `/${id}`, {
    body: { recurrence_rule: null, start_datetime: '2026-01-16T09:00' },
  });
  assert.equal(aus.status, 200, `das Abschalten darf nicht scheitern, bekommen ${aus.status}`);
  assert.equal(aus.body.data.recurrence_rule, null, 'die Regel ist geloescht');
  assert.match(aus.body.data.start_datetime, /^2026-01-16/, 'und das neue Datum steht');
});

test('PUT / — eine Serie mit eigener Zone wird an ihrem Ortstag geprueft', async () => {
  // 31. Januar 20:00 in New York steht als 1. Februar 01:00 UTC in der Zeile.
  // Fuer "am letzten Tag des Monats" zaehlt der Ortstag, also der 31.: die
  // Serie hat ein Vorkommen und ist gueltig. Ohne Zonenhinweis sah der Guard
  // den Ersten, hielt sie fuer leer und wies die Bearbeitung ab - fuer einen
  // Termin, den der Kalender daneben anzeigte.
  //
  // DER BODY LAESST DEN START IN RUHE (#1364). Bis v2.68.0 schrieb PUT den
  // rohen Wert, und dieser Test schickte den gespeicherten Instant einfach
  // zurueck. Seitdem wird ein `Z` im Body in die Wanduhrzeit des Haushalts
  // umgerechnet - in einem Haushalt westlich von UTC IST der 1. Februar 01:00Z
  // dann der 31. Januar, und die Gegenprobe unten waere zu Recht 200 statt 400.
  // Geprueft wird hier aber der GESPEICHERTE Instant, und der bleibt stehen,
  // wenn nur die Regel geaendert wird.
  const id = insertEvent({ title: 'NY-Serie', start_datetime: '2026-02-01T01:00:00Z' });
  db.prepare('UPDATE calendar_events SET tzid = ? WHERE id = ?').run('America/New_York', id);

  const res = await call('PUT', `/${id}`, { body: {
    title: 'NY-Serie',
    recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260220',
  } });
  assert.equal(res.status, 200, `erwartet 200, bekommen ${res.status}`);
  assert.equal(db.prepare('SELECT start_datetime FROM calendar_events WHERE id = ?').get(id).start_datetime,
    '2026-02-01T01:00:00Z', 'der gespeicherte Instant bleibt, was er war');

  // GEGENPROBE IM TEST SELBST: ohne eigene Zone ist der 1. Februar wirklich
  // kein Monatsletzter, und der Guard greift weiter. Sonst waere der Fix eine
  // Abschaltung mit Umweg.
  const ohne = insertEvent({ title: 'Ohne Zone', start_datetime: '2026-02-01T01:00:00Z' });
  const res2 = await call('PUT', `/${ohne}`, { body: {
    title: 'Ohne Zone',
    recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20260220',
  } });
  assert.equal(res2.status, 400, `ohne Zone erwartet 400, bekommen ${res2.status}`);
});

// ── Anhang folgt dem Dokumentenrecht (#1358) ──────────────────────────────────
// Ein Termin-Anhang liegt als Dokument im Dokumente-Modul. Wer dort nichts
// sehen darf - Mitgliedsrecht `documents: none`, ein Token ohne documents:read
// oder ein Dokument, das inzwischen privat ist -, bekommt den Anhang nicht:
// ID, Vorschau- und Download-URL, Name, Typ und Groesse sind `null`, auf jedem
// Leseweg des Kalenders.
test('Anhang: ohne Dokumentenrecht oder Sicht aufs Dokument nennt der Termin ihn nicht (#1358)', async () => {
  // Morgen um Mitternacht in der Haushaltszone: vor jedem spaeteren Vorkommen der offenen
  // Serien, die andere Tests dieser Datei anlegen. Zehn Tage voraus fiel der
  // Termin aus den 20 Plaetzen von /upcoming, sobald das Datum der Serien
  // (2026-01-15 taeglich und weitere) das Fenster fuellt.
  const { todayKey, shiftDateKey } = await import('../server/utils/timezone.js');
  const day = shiftDateKey(todayKey(db), 1);
  const dataUrl = `data:text/plain;base64,${Buffer.from('Geheimer Anhang').toString('base64')}`;
  const created = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Qzxanhangsrecht', start_datetime: `${day}T00:00`,
    attachment_data: dataUrl, attachment_name: 'vertrag.txt',
  } });
  assert.equal(created.status, 201);
  const eventId = created.body.data.id;
  const docId = created.body.data.attachment_document_id;
  assert.ok(docId);

  const attachmentFields = (event) => ({
    attachment_document_id: event.attachment_document_id,
    attachment_preview_url: event.attachment_preview_url,
    attachment_download_url: event.attachment_download_url,
    attachment_name: event.attachment_name,
    attachment_mime: event.attachment_mime,
    attachment_size: event.attachment_size,
    attachment_data: event.attachment_data,
  });
  const shown = {
    attachment_document_id: docId,
    attachment_preview_url: `/api/v1/documents/${docId}/preview`,
    attachment_download_url: `/api/v1/documents/${docId}/download`,
    attachment_name: 'vertrag.txt',
    attachment_mime: 'text/plain',
    attachment_size: Buffer.byteLength('Geheimer Anhang'),
    attachment_data: null,
  };
  const hidden = Object.fromEntries(Object.keys(shown).map((key) => [key, null]));

  // Jeder Leseweg: Einzelabruf, Fenster, anstehend, Suche.
  const readAll = async (actor) => {
    const one = await call('GET', `/${eventId}`, { actor });
    const range = await call('GET', `/?from=${day}&to=${shiftDateKey(day, 1)}`, { actor });
    const upcoming = await call('GET', '/upcoming?limit=20', { actor });
    const search = await call('GET', `/search?q=${encodeURIComponent('Qzxanhangsrecht')}`, { actor });
    for (const res of [one, range, upcoming, search]) assert.equal(res.status, 200);
    const pick = (list) => list.find((event) => event.id === eventId);
    return [['GET /:id', one.body.data], ['GET /', pick(range.body.data)],
      ['GET /upcoming', pick(upcoming.body.data)], ['GET /search', pick(search.body.data)]]
      .map(([path, event]) => { assert.ok(event, `Termin ist in ${path} da`); return attachmentFields(event); });
  };

  const NONE = { ...MARIA, moduleAccess: { documents: 'none' } };
  const TOKEN = { ...MARIA, authScopes: ['calendar:read'] };
  const TOKEN_DOCS = { ...MARIA, authScopes: ['calendar:read', 'documents:read'] };

  for (const fields of await readAll(MARIA)) assert.deepEqual(fields, shown, 'mit Dokumentenrecht bleibt der Anhang');
  for (const fields of await readAll({ ...MARIA, moduleAccess: { documents: 'read' } })) assert.deepEqual(fields, shown);
  for (const fields of await readAll(TOKEN_DOCS)) assert.deepEqual(fields, shown, 'Token mit documents:read');
  for (const fields of await readAll(NONE)) assert.deepEqual(fields, hidden, 'documents: none sieht keinen Anhang');
  for (const fields of await readAll(TOKEN)) assert.deepEqual(fields, hidden, 'Token ohne documents:read ebenso');

  // Das Dokument selbst wird privat: der Termin bleibt fuer alle sichtbar,
  // der Anhang nur fuer den, der das Dokument sieht.
  db.prepare("UPDATE family_documents SET visibility = 'private' WHERE id = ?").run(docId);
  for (const fields of await readAll(MARIA)) assert.deepEqual(fields, hidden, 'privates Dokument einer anderen Person');
  for (const fields of await readAll(ADMIN)) assert.deepEqual(fields, shown, 'wer es angelegt hat, sieht es weiter');

  // `attachment_locked` sagt nur, DASS ein Anhang haengt, den der Betrachter
  // nicht sieht - und nur, wer Dokumente lesen darf. Sonst `null`.
  const locked = async (actor) => (await call('GET', `/${eventId}`, { actor })).body.data.attachment_locked;
  assert.equal(await locked(MARIA), true, 'fremdes privates Dokument: gesperrt');
  assert.equal(await locked(ADMIN), false, 'die Erstellerin: nicht gesperrt');
  assert.equal(await locked(NONE), null, 'documents: none: nicht einmal das');
  assert.equal(await locked(TOKEN), null, 'Token ohne documents:read: ebenso');

  // Die verdeckten Antworten nennen die Nummer nirgends, auch nicht in einer URL.
  const raw = await call('GET', `/${eventId}`, { actor: NONE });
  assert.doesNotMatch(JSON.stringify(raw.body), new RegExp(`/documents/${docId}/`));
});

// ── Anhang hochladen ist eine Uebertragung ins Dokumente-Modul (#1358) ────────
// docs/DECISIONS.md Eintrag 10: ein neuer Anhang legt ein Dokument an und
// braucht deshalb das Dokumente-Schreibrecht (Mitgliedsrecht UND Token-Scope),
// geprueft vor jeder Suche. Und wer den gespeicherten Anhang nicht sieht, loest
// ihn weder durch Ersetzen noch durch Entfernen ab.
test('Anhang: Hochladen braucht documents-Schreibrecht, vor der Suche und ohne Dokument anzulegen (#1358)', async () => {
  const dataUrl = `data:text/plain;base64,${Buffer.from('Neuer Anhang').toString('base64')}`;
  const documents = () => db.prepare('SELECT COUNT(*) AS n FROM family_documents').get().n;
  const events = () => db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
  const READ_DOCS = { ...MARIA, moduleAccess: { documents: 'read' } };
  const TOKEN = { ...MARIA, authScopes: ['calendar:write', 'documents:read'] };
  const body = { title: 'Uploadprobe', start_datetime: '2041-02-01T09:00', attachment_data: dataUrl, attachment_name: 'a.txt' };

  for (const [label, actor] of [['documents: read', READ_DOCS], ['Token ohne documents:write', TOKEN]]) {
    const before = { documents: documents(), events: events() };
    const post = await call('POST', '/', { actor, body });
    assert.equal(post.status, 403, `${label}: POST mit Anhang`);
    assert.equal(post.body.reason, 'ATTACHMENT_UPLOAD_REFUSED');
    assert.deepEqual({ documents: documents(), events: events() }, before, `${label}: weder Termin noch Dokument angelegt`);
    const unknown = await call('PUT', '/987654', { actor, body: { title: 'x', attachment_data: dataUrl } });
    assert.deepEqual({ status: unknown.status, body: unknown.body }, { status: post.status, body: post.body },
      `${label}: die Absage kommt vor der Suche, ein unbekannter Termin antwortet gleich`);
  }
  const plain = await call('POST', '/', { actor: READ_DOCS, body: { title: 'Ohne Anhang', start_datetime: '2041-02-01T09:00' } });
  assert.equal(plain.status, 201, 'ohne Anhang reicht das Kalenderrecht');
  const withRight = await call('POST', '/', { actor: MARIA, body });
  assert.equal(withRight.status, 201, 'mit documents-Schreibrecht geht es');
});

test('Anhang: wer den gespeicherten nicht sieht, kann ihn weder ersetzen noch entfernen (#1358)', async () => {
  const dataUrl = (text) => `data:text/plain;base64,${Buffer.from(text).toString('base64')}`;
  const created = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Fremder Anhang', start_datetime: '2041-03-01T09:00',
    attachment_data: dataUrl('privat'), attachment_name: 'privat.txt',
  } });
  assert.equal(created.status, 201);
  const eventId = created.body.data.id;
  const docId = created.body.data.attachment_document_id;
  db.prepare("UPDATE family_documents SET visibility = 'private' WHERE id = ?").run(docId);
  const stored = () => db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?').get(eventId).attachment_document_id;

  const replace = await call('PUT', `/${eventId}`, { actor: MARIA, body: { attachment_data: dataUrl('neu'), attachment_name: 'neu.txt' } });
  assert.equal(replace.status, 403, 'Ersetzen eines unsichtbaren Anhangs');
  assert.equal(replace.body.reason, 'ATTACHMENT_CHANGE_REFUSED', 'mit einem Grund, den der Client uebersetzt');
  const remove = await call('PUT', `/${eventId}`, { actor: MARIA, body: { remove_attachment: true } });
  assert.equal(remove.status, 403, 'Entfernen eines unsichtbaren Anhangs');
  const nullData = await call('PUT', `/${eventId}`, { actor: MARIA, body: { attachment_data: null } });
  assert.equal(nullData.status, 403, 'attachment_data: null ist dasselbe Entfernen');
  assert.equal(stored(), docId, 'der Anhang bleibt');

  const edit = await call('PUT', `/${eventId}`, { actor: MARIA, body: { title: 'Nur der Titel' } });
  assert.equal(edit.status, 200, 'eine Bearbeitung ohne Anhangsfelder geht weiter');
  assert.equal(stored(), docId, 'und laesst den Anhang stehen');

  // Ohne Leserecht auf die Dokumente ist jedes Entfernen dieselbe 403 - auch
  // an einem Termin ohne Anhang, sonst verriete die Antwort, ob es einen gibt.
  const NONE = { ...MARIA, moduleAccess: { documents: 'none' } };
  const bare = await call('POST', '/', { actor: MARIA, body: { title: 'Ohne Anhang', start_datetime: '2041-03-02T09:00' } });
  const noneWith = await call('PUT', `/${eventId}`, { actor: NONE, body: { remove_attachment: true } });
  const noneWithout = await call('PUT', `/${bare.body.data.id}`, { actor: NONE, body: { remove_attachment: true } });
  assert.deepEqual({ status: noneWithout.status, body: noneWithout.body }, { status: noneWith.status, body: noneWith.body });
  assert.equal(noneWith.status, 403);

  const own = await call('PUT', `/${eventId}`, { actor: ADMIN, body: { remove_attachment: true } });
  assert.equal(own.status, 200, 'wer das Dokument sieht, darf den Anhang loesen');
  assert.equal(stored(), null);
});

test('Anhang: auch an einem Serientermin loest ihn nur, wer ihn sieht (#1358)', async () => {
  const created = await call('POST', '/', { actor: MARIA, body: {
    title: 'Serie mit Anhang', start_datetime: '2055-04-01T09:00:00', recurrence_rule: 'FREQ=DAILY;COUNT=5',
    attachment_data: `data:text/plain;base64,${Buffer.from('serie').toString('base64')}`, attachment_name: 's.txt',
  } });
  assert.equal(created.status, 201);
  const seriesId = created.body.data.id;
  const docId = created.body.data.attachment_document_id;
  // Das Dokument gehoert jetzt einer anderen Person und ist privat.
  db.prepare("UPDATE family_documents SET visibility = 'private', created_by = ? WHERE id = ?").run(ADMIN.id, docId);

  for (const route of [`/${seriesId}/occurrences/2055-04-02`, `/${seriesId}/occurrences/2055-04-03/following`]) {
    const remove = await call('PUT', route, { actor: MARIA, body: { remove_attachment: true } });
    assert.equal(remove.status, 403, `${route}: Entfernen`);
    const replace = await call('PUT', route, { actor: MARIA, body: {
      attachment_data: `data:text/plain;base64,${Buffer.from('neu').toString('base64')}`, attachment_name: 'n.txt',
    } });
    assert.equal(replace.status, 403, `${route}: Ersetzen`);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_events WHERE recurrence_parent_id = ?').get(seriesId).n, 0,
    'keine Ausnahme angelegt');
  const upload = await call('PUT', `/987654/occurrences/2055-04-02`, { actor: { ...MARIA, moduleAccess: { documents: 'read' } }, body: {
    attachment_data: `data:text/plain;base64,${Buffer.from('x').toString('base64')}`,
  } });
  assert.equal(upload.status, 403, 'Hochladen ohne Schreibrecht: 403 vor der Seriensuche');
});

// ── Das Speichern eines Termins oeffnet kein fremdes Dokument (#1358) ─────────
// Der Anhang folgt Sichtbarkeit und Zuweisung des Termins. Weiter oeffnen darf
// das nur, wer Dokumente schreiben darf UND das Dokument sieht; sonst bleibt es
// unangetastet (#1443). Und ein Split oder Abloesen kopiert den Anhang nur fuer
// so jemanden.
test('Anhang: Bearbeiten durch eine Nicht-Sehende oeffnet das Dokument nicht wieder - Einzeltermin und Serie (#1358)', async () => {
  const dataUrl = `data:text/plain;base64,${Buffer.from('privat').toString('base64')}`;
  const docRow = (id) => ({ ...db.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(id) });
  const access = (id) => db.prepare('SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id')
    .all(id).map((r) => r.user_id);
  for (const recurrence_rule of [null, 'FREQ=DAILY;COUNT=3']) {
    const created = await call('POST', '/', { actor: ADMIN, body: {
      title: 'Sync-Probe', start_datetime: '2042-01-01T09:00', recurrence_rule,
      attachment_data: dataUrl, attachment_name: 'p.txt',
    } });
    assert.equal(created.status, 201);
    const eventId = created.body.data.id;
    const docId = created.body.data.attachment_document_id;
    db.prepare("UPDATE family_documents SET visibility = 'private' WHERE id = ?").run(docId);
    const label = recurrence_rule ? 'Serie' : 'Einzeltermin';

    for (const actor of [MARIA, { ...MARIA, moduleAccess: { documents: 'none' } }, { ...MARIA, authScopes: ['calendar:write'] }]) {
      const edit = await call('PUT', `/${eventId}`, { actor, body: { title: 'Nur der Titel', visibility: 'all' } });
      assert.equal(edit.status, 200, `${label}: Bearbeiten geht`);
      assert.deepEqual(docRow(docId), { visibility: 'private' }, `${label}: das Dokument bleibt privat`);
      const seen = await call('GET', `/${eventId}`, { actor: MARIA });
      assert.equal(seen.body.data.attachment_name, null, `${label}: und bleibt fuer Maria verborgen`);
    }

    // Eingeschraenkt auf TOM: eine Nicht-Sehende fuegt sich hinzu - der Zugriff waechst nicht.
    db.prepare("UPDATE family_documents SET visibility = 'restricted' WHERE id = ?").run(docId);
    db.prepare('INSERT OR IGNORE INTO family_document_access (document_id, user_id) VALUES (?, ?)').run(docId, TOM.id);
    const widen = await call('PUT', `/${eventId}`, { actor: MARIA, body: { visibility: 'assignees', assigned_to: [TOM.id, MARIA.id] } });
    assert.equal(widen.status, 200);
    assert.deepEqual({ ...docRow(docId), access: access(docId) }, { visibility: 'restricted', access: [TOM.id] },
      `${label}: Maria bekommt keinen Zugriff`);
    // Auch verengen darf sie nicht: Toms Freigabe hat die Besitzerin gesetzt (#1443).
    const narrow = await call('PUT', `/${eventId}`, { actor: MARIA, body: { visibility: 'assignees', assigned_to: [MARIA.id] } });
    assert.equal(narrow.status, 200);
    assert.deepEqual(access(docId), [TOM.id], `${label}: TOM behaelt die Freigabe, niemand kommt dazu`);

    // Wer das Dokument sieht und schreiben darf, oeffnet es wie bisher.
    const owner = await call('PUT', `/${eventId}`, { actor: ADMIN, body: { visibility: 'all' } });
    assert.equal(owner.status, 200);
    assert.deepEqual(docRow(docId), { visibility: 'family' }, `${label}: die Erstellerin darf es oeffnen`);
  }
});

// ── Ein fremdes Speichern nimmt der Besitzerin keine Freigabe weg (#1443) ─────
// #1358/#1432 liessen Nicht-Verwaltende das Anhang-Dokument nur noch verengen.
// Auch das aenderte aber, wer ein fremdes Dokument sieht: jedes Speichern (auch
// nur des Titels) loeschte die Freigaben, die die Besitzerin im Dokumente-Modul
// gesetzt hatte, und ein privater Termin machte das Dokument privat. Wer das
// Dokument nicht verwalten darf, laesst seine Rechte jetzt ganz stehen.
test('Anhang: ein Speichern ohne Verwaltungsrecht laesst Sichtbarkeit und Freigaben des Dokuments stehen (#1443)', async () => {
  const dataUrl = `data:text/plain;base64,${Buffer.from('freigabe').toString('base64')}`;
  const state = (id) => ({
    visibility: db.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(id).visibility,
    access: db.prepare('SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id')
      .all(id).map((r) => r.user_id),
  });
  const actors = [
    ['ohne Dokumentenrecht', { ...MARIA, moduleAccess: { documents: 'none' } }],
    ['Token nur calendar:write', { ...MARIA, authScopes: ['calendar:write'] }],
    ['sieht das Dokument, verwaltet es nicht', MARIA],
  ];
  for (const recurrence_rule of [null, 'FREQ=DAILY;COUNT=3']) {
    for (const [who, actor] of actors) {
      const label = `${recurrence_rule ? 'Serie' : 'Einzeltermin'}, ${who}`;
      const created = await call('POST', '/', { actor: ADMIN, body: {
        title: 'Freigabe-Probe', start_datetime: '2044-01-01T09:00', recurrence_rule,
        visibility: 'assignees', assigned_to: [MARIA.id],
        attachment_data: dataUrl, attachment_name: 'f.txt',
      } });
      assert.equal(created.status, 201, `${label}: ${JSON.stringify(created.body)}`);
      const eventId = created.body.data.id;
      const docId = created.body.data.attachment_document_id;
      assert.deepEqual(state(docId), { visibility: 'restricted', access: [MARIA.id] });
      // Die Besitzerin gibt das Dokument im Dokumente-Modul zusaetzlich Tom frei,
      // der nicht am Termin steht.
      db.prepare('INSERT INTO family_document_access (document_id, user_id) VALUES (?, ?)').run(docId, TOM.id);
      const owned = { visibility: 'restricted', access: [MARIA.id, TOM.id] };

      const title = await call('PUT', `/${eventId}`, { actor, body: { title: 'Nur der Titel' } });
      assert.equal(title.status, 200, `${label}: Titel speichern`);
      assert.deepEqual(state(docId), owned, `${label}: ein Titel-Speichern nimmt Tom die Freigabe nicht`);

      const assignees = await call('PUT', `/${eventId}`, { actor, body: { visibility: 'assignees', assigned_to: [MARIA.id] } });
      assert.equal(assignees.status, 200, `${label}: Zugewiesene speichern`);
      assert.deepEqual(state(docId), owned, `${label}: Zugewiesene speichern nimmt Tom die Freigabe nicht`);

      const hidden = await call('PUT', `/${eventId}`, { actor, body: { visibility: 'private' } });
      assert.equal(hidden.status, 200, `${label}: privat stellen`);
      assert.deepEqual(state(docId), owned, `${label}: ein privater Termin macht das fremde Dokument nicht privat`);

      // Ein Familien-Dokument an einem Termin fuer Zugewiesene bleibt family.
      db.prepare("UPDATE calendar_events SET visibility = 'all' WHERE id = ?").run(eventId);
      db.prepare("UPDATE family_documents SET visibility = 'family' WHERE id = ?").run(docId);
      db.prepare('DELETE FROM family_document_access WHERE document_id = ?').run(docId);
      const narrow = await call('PUT', `/${eventId}`, { actor, body: { visibility: 'assignees', assigned_to: [MARIA.id] } });
      assert.equal(narrow.status, 200, `${label}: auf Zugewiesene stellen`);
      assert.deepEqual(state(docId), { visibility: 'family', access: [] },
        `${label}: das Familien-Dokument bleibt, wie die Besitzerin es gesetzt hat`);

      // Die Besitzerin selbst gleicht ab, sobald sich die Zugewiesenen aendern.
      const owner = await call('PUT', `/${eventId}`, { actor: ADMIN, body: { assigned_to: [MARIA.id, TOM.id] } });
      assert.equal(owner.status, 200);
      assert.deepEqual(state(docId), { visibility: 'restricted', access: [MARIA.id, TOM.id] },
        `${label}: die Besitzerin verengt ihr eigenes Dokument auf die Zugewiesenen`);
    }
  }
});

test('Anhang: die Besitzerin gleicht nur ab, wenn sich Sichtbarkeit oder Zugewiesene aendern (#1443)', async () => {
  // Auch ein Speichern der Besitzerin lief bisher jedes Mal ueber das Dokument:
  // ein reines Titel- oder Zeit-Speichern loeschte die Freigaben, die sie im
  // Dokumente-Modul an Personen ausserhalb des Termins vergeben hatte.
  const dataUrl = `data:text/plain;base64,${Buffer.from('besitz').toString('base64')}`;
  const state = (id) => ({
    visibility: db.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(id).visibility,
    access: db.prepare('SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id')
      .all(id).map((r) => r.user_id),
  });
  const shareWithTom = (id) => db.prepare('INSERT OR IGNORE INTO family_document_access (document_id, user_id) VALUES (?, ?)')
    .run(id, TOM.id);
  for (const recurrence_rule of [null, 'FREQ=DAILY;COUNT=3']) {
    const label = recurrence_rule ? 'Serie' : 'Einzeltermin';
    const created = await call('POST', '/', { actor: ADMIN, body: {
      title: 'Besitz-Probe', start_datetime: '2046-01-01T09:00', recurrence_rule,
      visibility: 'assignees', assigned_to: [MARIA.id],
      attachment_data: dataUrl, attachment_name: 'b.txt',
    } });
    assert.equal(created.status, 201);
    const eventId = created.body.data.id;
    const docId = created.body.data.attachment_document_id;
    shareWithTom(docId);
    const owned = { visibility: 'restricted', access: [MARIA.id, TOM.id] };

    for (const body of [
      { title: 'Nur der Titel' },
      { start_datetime: '2046-01-01T10:00' },
      { title: 'Alles gleich', visibility: 'assignees', assigned_to: [MARIA.id] },
    ]) {
      const save = await call('PUT', `/${eventId}`, { actor: ADMIN, body });
      assert.equal(save.status, 200, `${label} ${JSON.stringify(body)}: ${JSON.stringify(save.body)}`);
      assert.deepEqual(state(docId), owned, `${label} ${JSON.stringify(body)}: Toms Freigabe bleibt`);
    }

    // Aendert sich, wer den Termin sieht, gleicht sie weiter ab.
    const assignees = await call('PUT', `/${eventId}`, { actor: ADMIN, body: { assigned_to: [MARIA.id, ADMIN.id] } });
    assert.equal(assignees.status, 200);
    assert.deepEqual(state(docId), { visibility: 'restricted', access: [ADMIN.id, MARIA.id] },
      `${label}: neue Zugewiesene - das Dokument folgt dem Termin`);
    const all = await call('PUT', `/${eventId}`, { actor: ADMIN, body: { visibility: 'all' } });
    assert.equal(all.status, 200);
    assert.deepEqual(state(docId), { visibility: 'family', access: [] }, `${label}: fuer alle - das Dokument auch`);
    const hidden = await call('PUT', `/${eventId}`, { actor: ADMIN, body: { visibility: 'private' } });
    assert.equal(hidden.status, 200);
    assert.deepEqual(state(docId), { visibility: 'private', access: [] }, `${label}: privat - das Dokument auch`);
  }

  // Dieselbe Regel an einer Einzelausnahme mit eigenem Anhang.
  const series = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Besitz-Ausnahme', start_datetime: '2046-02-01T09:00:00', recurrence_rule: 'FREQ=DAILY;COUNT=3',
    visibility: 'assignees', assigned_to: [MARIA.id],
  } });
  assert.equal(series.status, 201);
  const route = `/${series.body.data.id}/occurrences/2046-02-02`;
  const upload = await call('PUT', route, { actor: ADMIN, body: { attachment_data: dataUrl, attachment_name: 'a.txt' } });
  assert.equal(upload.status, 200, JSON.stringify(upload.body));
  const childId = upload.body.data.id;
  const docId = db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?').get(childId).attachment_document_id;
  assert.deepEqual(state(docId), { visibility: 'restricted', access: [MARIA.id] }, 'Einzelausnahme: der neue Anhang folgt ihr');
  shareWithTom(docId);
  const title = await call('PUT', route, { actor: ADMIN, body: { title: 'Nur der Titel' } });
  assert.equal(title.status, 200, JSON.stringify(title.body));
  assert.deepEqual(state(docId), { visibility: 'restricted', access: [MARIA.id, TOM.id] },
    'Einzelausnahme: ein Titel-Speichern laesst Toms Freigabe stehen');
  const hidden = await call('PUT', route, { actor: ADMIN, body: { visibility: 'private' } });
  assert.equal(hidden.status, 200, JSON.stringify(hidden.body));
  assert.deepEqual(state(docId), { visibility: 'private', access: [] }, 'Einzelausnahme: privat - das Dokument auch');
});

test('Anhang: ein neu hochgeladener Anhang folgt dem Termin, auch wenn er der Terminerstellerin gehoert (#1443)', async () => {
  // Ein neues Anhang-Dokument entsteht als `family` und bekommt die Rechte des
  // Termins erst beim Abgleich. Laedt eine Zugewiesene es an einen fremden
  // Termin, gehoert es der Terminerstellerin - der Abgleich muss trotzdem greifen,
  // sonst saehe die ganze Familie einen Anhang eines Termins fuer Zugewiesene.
  const created = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Upload-Probe', start_datetime: '2045-01-01T09:00',
    visibility: 'assignees', assigned_to: [MARIA.id],
  } });
  assert.equal(created.status, 201);
  const upload = await call('PUT', `/${created.body.data.id}`, { actor: MARIA, body: {
    attachment_data: `data:text/plain;base64,${Buffer.from('neu').toString('base64')}`, attachment_name: 'neu.txt',
  } });
  assert.equal(upload.status, 200, JSON.stringify(upload.body));
  const docId = db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?')
    .get(created.body.data.id).attachment_document_id;
  assert.ok(docId, 'der Anhang ist gespeichert');
  assert.equal(db.prepare('SELECT created_by FROM family_documents WHERE id = ?').get(docId).created_by, ADMIN.id,
    'er gehoert der Terminerstellerin');
  assert.deepEqual({
    visibility: db.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(docId).visibility,
    access: db.prepare('SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id')
      .all(docId).map((r) => r.user_id),
  }, { visibility: 'restricted', access: [MARIA.id] }, 'und ist nur fuer die Zugewiesenen sichtbar');

  // Derselbe Weg ueber eine Einzelausnahme einer fremden Serie.
  const series = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Upload-Serie', start_datetime: '2045-02-01T09:00:00', recurrence_rule: 'FREQ=DAILY;COUNT=3',
    visibility: 'assignees', assigned_to: [MARIA.id],
  } });
  assert.equal(series.status, 201);
  const occurrence = await call('PUT', `/${series.body.data.id}/occurrences/2045-02-02`, { actor: MARIA, body: {
    attachment_data: `data:text/plain;base64,${Buffer.from('neu').toString('base64')}`, attachment_name: 'neu.txt',
  } });
  assert.equal(occurrence.status, 200, JSON.stringify(occurrence.body));
  const occurrenceDoc = db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?')
    .get(occurrence.body.data.id).attachment_document_id;
  assert.ok(occurrenceDoc && occurrenceDoc !== docId, 'die Ausnahme hat ihren eigenen Anhang');
  assert.deepEqual({
    visibility: db.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(occurrenceDoc).visibility,
    access: db.prepare('SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id')
      .all(occurrenceDoc).map((r) => r.user_id),
  }, { visibility: 'restricted', access: [MARIA.id] }, 'Einzelausnahme: nur fuer die Zugewiesenen sichtbar');
});

test('Anhang: Split und Abloesen kopieren kein Dokument ohne Sicht oder Schreibrecht (#1358)', async () => {
  const dataUrl = `data:text/plain;base64,${Buffer.from('serie').toString('base64')}`;
  const documents = () => db.prepare('SELECT COUNT(*) AS n FROM family_documents').get().n;
  const cases = [
    ['fremdes privates Dokument', MARIA, 'private'],
    ['documents: none', { ...MARIA, moduleAccess: { documents: 'none' } }, 'family'],
    ['Token nur calendar:write', { ...MARIA, authScopes: ['calendar:write'] }, 'family'],
  ];
  let year = 2060;
  for (const [label, actor, docVisibility] of cases) {
    // Split ueber /following.
    year += 1;
    const series = await call('POST', '/', { actor: MARIA, body: {
      title: `Split ${label}`, start_datetime: `${year}-01-01T09:00:00`, recurrence_rule: 'FREQ=DAILY;COUNT=5',
      attachment_data: dataUrl, attachment_name: 's.txt',
    } });
    assert.equal(series.status, 201);
    const docId = series.body.data.attachment_document_id;
    db.prepare('UPDATE family_documents SET visibility = ?, created_by = ? WHERE id = ?').run(docVisibility, ADMIN.id, docId);
    const before = documents();
    const split = await call('PUT', `/${series.body.data.id}/occurrences/${year}-01-03/following`, {
      actor, body: { title: 'Nachfolger' },
    });
    assert.equal(split.status, 201, `${label}: der Split geht weiter`);
    assert.equal(split.body.data.attachment_document_id, null, `${label}: der Nachfolger hat keinen Anhang`);
    assert.equal(db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?').get(split.body.data.id)
      .attachment_document_id, null, `${label}: auch gespeichert nicht`);
    assert.equal(documents(), before, `${label}: keine Dokumentkopie`);
    assert.equal(db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?').get(series.body.data.id)
      .attachment_document_id, docId, `${label}: das Original bleibt an der alten Serie`);

    // Abloesen: eine Ausnahme verwaist, weil die Regel sich aendert.
    year += 1;
    const detachSeries = await call('POST', '/', { actor: MARIA, body: {
      title: `Detach ${label}`, start_datetime: `${year}-01-01T09:00:00`, recurrence_rule: 'FREQ=DAILY;COUNT=5',
      attachment_data: dataUrl, attachment_name: 'd.txt',
    } });
    const seriesId = detachSeries.body.data.id;
    const detachDoc = detachSeries.body.data.attachment_document_id;
    const override = await call('PUT', `/${seriesId}/occurrences/${year}-01-03`, { actor: MARIA, body: { title: 'Ausnahme' } });
    assert.equal(override.status, 200);
    db.prepare('UPDATE family_documents SET visibility = ?, created_by = ? WHERE id = ?').run(docVisibility, ADMIN.id, detachDoc);
    const beforeDetach = documents();
    const rule = { recurrence_rule: 'FREQ=WEEKLY;COUNT=3' };
    const conflict = await call('PUT', `/${seriesId}`, { actor, body: rule });
    assert.equal(conflict.status, 409, `${label}: die verwaiste Ausnahme wird erst bestaetigt`);
    const detached = await call('PUT', `/${seriesId}`, {
      actor, body: { ...rule, confirmed_orphan_count: conflict.body.orphaned_override_count },
    });
    assert.equal(detached.status, 200, `${label}: das Abloesen geht weiter`);
    assert.equal(db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?').get(override.body.data.id)
      .attachment_document_id, null, `${label}: die abgeloeste Ausnahme hat keinen Anhang`);
    assert.equal(documents(), beforeDetach, `${label}: keine Dokumentkopie beim Abloesen`);
  }

  // Die Gegenrichtung: mit Sicht und Schreibrecht wird wie bisher kopiert.
  const own = await call('POST', '/', { actor: MARIA, body: {
    title: 'Split eigen', start_datetime: '2070-01-01T09:00:00', recurrence_rule: 'FREQ=DAILY;COUNT=5',
    attachment_data: dataUrl, attachment_name: 'e.txt',
  } });
  const before = documents();
  const split = await call('PUT', `/${own.body.data.id}/occurrences/2070-01-03/following`, { actor: MARIA, body: { title: 'Nachfolger' } });
  assert.equal(split.status, 201);
  assert.ok(split.body.data.attachment_document_id, 'eigene Serie: der Nachfolger bekommt seine Kopie');
  assert.equal(documents(), before + 1);
});

test('Anhang: weiter oeffnen darf nur, wer das Dokument verwalten darf - Sehen reicht nicht (#1358)', async () => {
  // Wie im Dokumente-Modul (canManageDocument): Erstellerin oder Admin. Eine
  // Zugewiesene mit documents:write sieht das Dokument, gehoert ihr aber nicht.
  const created = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Verwalten-Probe', start_datetime: '2043-01-01T09:00', visibility: 'assignees', assigned_to: [MARIA.id],
    attachment_data: `data:text/plain;base64,${Buffer.from('eng').toString('base64')}`, attachment_name: 'e.txt',
  } });
  assert.equal(created.status, 201);
  const eventId = created.body.data.id;
  const docId = created.body.data.attachment_document_id;
  const visibility = () => db.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(docId).visibility;
  assert.equal(visibility(), 'restricted');
  const seen = await call('GET', `/${eventId}`, { actor: MARIA });
  assert.equal(seen.body.data.attachment_document_id, docId, 'Maria sieht das Dokument');

  const widen = await call('PUT', `/${eventId}`, { actor: MARIA, body: { visibility: 'all' } });
  assert.equal(widen.status, 200);
  assert.equal(visibility(), 'restricted', 'Maria macht das Dokument nicht family');

  // Abgeglichen wird nur, wenn das Speichern die Sichtbarkeit aendert (#1443):
  // der Termin steht nach Marias Speichern schon auf `all`.
  db.prepare("UPDATE calendar_events SET visibility = 'assignees' WHERE id = ?").run(eventId);
  const owner = await call('PUT', `/${eventId}`, { actor: ADMIN, body: { visibility: 'all' } });
  assert.equal(owner.status, 200);
  assert.equal(visibility(), 'family', 'die Erstellerin darf es');
});

test('Anhang: die Kopie beim Split behaelt die Freigaben der Quelle (#1358, Review)', async () => {
  // Eine Zugewiesene mit documents:write und Freigabe auf das eingeschraenkte
  // Dokument teilt die Serie. Die Kopie gehoert der Besitzerin des Quelldokuments; ohne die
  // Freigaben der Quelle saehe sie am Nachfolger niemand ausser dieser.
  const created = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Freigabe-Split', start_datetime: '2071-01-01T09:00:00', recurrence_rule: 'FREQ=DAILY;COUNT=5',
    visibility: 'assignees', assigned_to: [MARIA.id],
    attachment_data: `data:text/plain;base64,${Buffer.from('frei').toString('base64')}`, attachment_name: 'f.txt',
  } });
  assert.equal(created.status, 201);
  const sourceId = created.body.data.attachment_document_id;
  const access = (id) => db.prepare('SELECT user_id FROM family_document_access WHERE document_id = ? ORDER BY user_id')
    .all(id).map((r) => r.user_id);
  assert.deepEqual(access(sourceId), [MARIA.id]);

  const split = await call('PUT', `/${created.body.data.id}/occurrences/2071-01-03/following`, { actor: MARIA, body: { title: 'Nachfolger' } });
  assert.equal(split.status, 201, JSON.stringify(split.body));
  const cloneId = split.body.data.attachment_document_id;
  assert.ok(cloneId && cloneId !== sourceId, 'Maria sieht die Kopie am Nachfolger');
  assert.deepEqual(access(cloneId), [MARIA.id], 'die Kopie traegt die Freigabe der Quelle');
  assert.equal(db.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(cloneId).visibility, 'restricted',
    'und wird nicht weiter als die Quelle');
  assert.equal(db.prepare('SELECT created_by FROM family_documents WHERE id = ?').get(cloneId).created_by, ADMIN.id,
    'die Kopie gehoert der Besitzerin der Quelle, nicht Maria');

  // Maria verwaltet die Kopie nicht: am Nachfolger weitet sie nichts.
  const widen = await call('PUT', `/${split.body.data.id}`, { actor: MARIA, body: { visibility: 'all' } });
  assert.equal(widen.status, 200, JSON.stringify(widen.body));
  assert.equal(db.prepare('SELECT visibility FROM family_documents WHERE id = ?').get(cloneId).visibility, 'restricted',
    'die Kopie bleibt eingeschraenkt');
  assert.deepEqual(access(cloneId), [MARIA.id]);
});

test('Anhang: die Kopie gehoert der Besitzerin des Quelldokuments, nicht der Terminerstellerin (#1358)', async () => {
  const created = await call('POST', '/', { actor: MARIA, body: {
    title: 'Besitz-Split', start_datetime: '2072-01-01T09:00:00', recurrence_rule: 'FREQ=DAILY;COUNT=5',
    attachment_data: `data:text/plain;base64,${Buffer.from('besitz').toString('base64')}`, attachment_name: 'b.txt',
  } });
  assert.equal(created.status, 201);
  const sourceId = created.body.data.attachment_document_id;
  // Das Dokument gehoert Tom, nicht Maria, die den Termin angelegt hat.
  db.prepare("UPDATE family_documents SET created_by = ?, visibility = 'family' WHERE id = ?").run(TOM.id, sourceId);
  const split = await call('PUT', `/${created.body.data.id}/occurrences/2072-01-03/following`, { actor: MARIA, body: { title: 'Nachfolger' } });
  assert.equal(split.status, 201, JSON.stringify(split.body));
  const cloneId = split.body.data.attachment_document_id;
  assert.ok(cloneId && cloneId !== sourceId);
  assert.equal(db.prepare('SELECT created_by FROM family_documents WHERE id = ?').get(cloneId).created_by, TOM.id,
    'die Kopie gehoert Tom, der Besitzerin der Quelle');
});

test('Anhang: teilt eine Nicht-Besitzerin die Serie und weist neu zu, meldet der Nachfolger den Anhang als gesperrt (#1358)', async () => {
  // Die Kopie gehoert der Besitzerin der Quelle und traegt deren Freigaben;
  // eine Nicht-Besitzerin gleicht sie nicht auf die neuen Zugewiesenen ab (#1443). Wer
  // Dokumente lesen darf, bekommt `attachment_locked` - der Dialog zeigt dann
  // "Anhang vorhanden (privat)"; freigeben kann die Besitzerin oder ein Admin.
  const created = await call('POST', '/', { actor: ADMIN, body: {
    title: 'Umzug-Split', start_datetime: '2073-01-01T09:00:00', recurrence_rule: 'FREQ=DAILY;COUNT=5',
    visibility: 'assignees', assigned_to: [MARIA.id],
    attachment_data: `data:text/plain;base64,${Buffer.from('umzug').toString('base64')}`, attachment_name: 'u.txt',
  } });
  assert.equal(created.status, 201);
  const split = await call('PUT', `/${created.body.data.id}/occurrences/2073-01-03/following`, {
    actor: MARIA, body: { title: 'Nachfolger', assigned_to: [TOM.id] },
  });
  assert.equal(split.status, 201, JSON.stringify(split.body));
  const successorId = split.body.data.id;
  const asTom = await call('GET', `/${successorId}`, { actor: TOM });
  assert.equal(asTom.status, 200);
  assert.equal(asTom.body.data.attachment_document_id, null, 'Tom sieht das Dokument nicht');
  assert.equal(asTom.body.data.attachment_locked, true, 'aber dass ein Anhang da ist - der Dialog zeigt den Hinweis');
  const asAdmin = await call('GET', `/${successorId}`, { actor: ADMIN });
  assert.ok(asAdmin.body.data.attachment_document_id, 'die Besitzerin sieht ihn und kann ihn freigeben');
});

test('Anhang: die Kopie prueft Recht und Quelle nach dem Lesen der Datei erneut (#1358, kein await zwischen Lesen und Schreiben)', async () => {
  // Waehrend die Quelldatei gelesen wird (entfernter Speicher, hier ein
  // gepatchtes fs.stat), stellt Tom sein Dokument auf privat. Die Kopie darf
  // danach nicht mehr entstehen - weder als Zeile noch als liegengebliebene Datei.
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuvomi-clone-race-'));
  const previousEnabled = process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
  const previousPath = process.env.DOCUMENT_STORAGE_LOCAL_PATH;
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'true';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = dir;
  const fsp = fs.default;
  const originalStat = fsp.stat;
  const listFiles = async () => (await fs.readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile()).length;
  try {
    for (const [label, change] of [
      ['auf privat gestellt', (docId) => db.prepare("UPDATE family_documents SET visibility = 'private' WHERE id = ?").run(docId)],
      ['Freigabe entzogen', (docId) => db.prepare('DELETE FROM family_document_access WHERE document_id = ? AND user_id = ?').run(docId, MARIA.id)],
    ]) {
      const year = label === 'auf privat gestellt' ? 2074 : 2075;
      const created = await call('POST', '/', { actor: MARIA, body: {
        title: `Race ${label}`, start_datetime: `${year}-01-01T09:00:00`, recurrence_rule: 'FREQ=DAILY;COUNT=5',
        attachment_data: `data:text/plain;base64,${Buffer.from('race').toString('base64')}`, attachment_name: 'r.txt',
      } });
      assert.equal(created.status, 201);
      const sourceId = created.body.data.attachment_document_id;
      // Das Dokument gehoert Tom; Maria sieht es zu Beginn (family bzw. Freigabe).
      if (label === 'auf privat gestellt') {
        db.prepare("UPDATE family_documents SET created_by = ?, visibility = 'family' WHERE id = ?").run(TOM.id, sourceId);
      } else {
        db.prepare("UPDATE family_documents SET created_by = ?, visibility = 'restricted' WHERE id = ?").run(TOM.id, sourceId);
        db.prepare('INSERT OR IGNORE INTO family_document_access (document_id, user_id) VALUES (?, ?)').run(sourceId, MARIA.id);
      }
      const documentsBefore = db.prepare('SELECT COUNT(*) AS n FROM family_documents').get().n;
      const filesBefore = await listFiles();
      let changed = false;
      fsp.stat = async (...args) => {
        if (!changed) { changed = true; change(sourceId); }
        return originalStat.apply(fsp, args);
      };
      let split;
      try {
        split = await call('PUT', `/${created.body.data.id}/occurrences/${year}-01-03/following`, { actor: MARIA, body: { title: 'Nachfolger' } });
      } finally {
        fsp.stat = originalStat;
      }
      assert.equal(changed, true, `${label}: die Datei wurde gelesen`);
      assert.equal(split.status, 201, `${label}: der Split geht weiter`);
      assert.equal(split.body.data.attachment_document_id, null, `${label}: keine Kopie mehr, der Nachfolger hat keinen Anhang`);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM family_documents').get().n, documentsBefore, `${label}: keine neue Zeile`);
      assert.equal(await listFiles(), filesBefore, `${label}: die bereitgestellte Datei ist wieder weg`);
    }
  } finally {
    fsp.stat = originalStat;
    if (previousEnabled === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
    else process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = previousEnabled;
    if (previousPath === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_PATH;
    else process.env.DOCUMENT_STORAGE_LOCAL_PATH = previousPath;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// ── Ersetzen prueft das Recht nach dem Hochladen erneut (#1358) ──────────────
// Zwischen der fruehen Sperrpruefung und dem Schreiben liegt das Bereitstellen
// der neuen Datei (await). Stellt die Besitzerin das Dokument in dieser Zeit auf
// privat oder entzieht die Freigabe, darf der Request den Anhang nicht mehr
// abloesen: 403 wie die fruehe Pruefung, nichts geschrieben, keine Waise.
async function withUploadRace(run) {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'yuvomi-replace-race-'));
  const previousEnabled = process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
  const previousPath = process.env.DOCUMENT_STORAGE_LOCAL_PATH;
  process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = 'true';
  process.env.DOCUMENT_STORAGE_LOCAL_PATH = dir;
  const fsp = fs.default;
  const originalWrite = fsp.writeFile;
  const files = async () => (await fs.readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile()).length;
  let onWrite = null;
  fsp.writeFile = async (...args) => {
    const hook = onWrite;
    onWrite = null;
    if (hook) hook();
    return originalWrite.apply(fsp, args);
  };
  try {
    return await run({ files, armWrite: (hook) => { onWrite = hook; } });
  } finally {
    fsp.writeFile = originalWrite;
    if (previousEnabled === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_ENABLED;
    else process.env.DOCUMENT_STORAGE_LOCAL_ENABLED = previousEnabled;
    if (previousPath === undefined) delete process.env.DOCUMENT_STORAGE_LOCAL_PATH;
    else process.env.DOCUMENT_STORAGE_LOCAL_PATH = previousPath;
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const RACE_CASES = [
  ['auf privat gestellt', (docId) => {
    db.prepare("UPDATE family_documents SET created_by = ?, visibility = 'family' WHERE id = ?").run(TOM.id, docId);
  }, (docId) => db.prepare("UPDATE family_documents SET visibility = 'private' WHERE id = ?").run(docId)],
  ['Freigabe entzogen', (docId) => {
    db.prepare("UPDATE family_documents SET created_by = ?, visibility = 'restricted' WHERE id = ?").run(TOM.id, docId);
    db.prepare('INSERT OR IGNORE INTO family_document_access (document_id, user_id) VALUES (?, ?)').run(docId, MARIA.id);
  }, (docId) => db.prepare('DELETE FROM family_document_access WHERE document_id = ? AND user_id = ?').run(docId, MARIA.id)],
];

/** Faehrt beide Faelle und sammelt die Befunde - kein Abbruch beim ersten. */
async function raceEachCase(route, { recurrence_rule = null, year }) {
  const failures = [];
  await withUploadRace(async ({ files, armWrite }) => {
    let offset = 0;
    for (const [label, share, revoke] of RACE_CASES) {
      offset += 1;
      const start = `${year + offset}-01-01T09:00:00`;
      const created = await call('POST', '/', { actor: MARIA, body: {
        title: `Ersetzen ${label}`, start_datetime: start, recurrence_rule,
        attachment_data: `data:text/plain;base64,${Buffer.from('alt').toString('base64')}`, attachment_name: 'alt.txt',
      } });
      const eventId = created.body.data.id;
      const docId = created.body.data.attachment_document_id;
      share(docId);
      const counts = () => ({
        documents: db.prepare('SELECT COUNT(*) AS n FROM family_documents').get().n,
        events: db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n,
      });
      const before = { ...counts(), files: await files() };
      let revoked = false;
      armWrite(() => { revoked = true; revoke(docId); });
      const res = await call('PUT', route(eventId, year + offset), { actor: MARIA, body: {
        attachment_data: `data:text/plain;base64,${Buffer.from('neu').toString('base64')}`, attachment_name: 'neu.txt',
      } });
      const after = { ...counts(), files: await files() };
      const check = (ok, what) => { if (!ok) failures.push(`${label}: ${what}`); };
      check(revoked, 'die neue Datei wurde nicht bereitgestellt');
      check(res.status === 403 && res.body?.reason === 'ATTACHMENT_CHANGE_REFUSED', `403 erwartet, bekam ${res.status}`);
      check(db.prepare('SELECT attachment_document_id FROM calendar_events WHERE id = ?').get(eventId).attachment_document_id === docId,
        'der Anhang wurde abgeloest');
      check(JSON.stringify(after) === JSON.stringify(before), `geschrieben oder liegengeblieben: ${JSON.stringify({ before, after })}`);
    }
  });
  return failures;
}

test('Anhang ersetzen: PUT /:id prueft das Recht nach dem Hochladen erneut (#1358)', async () => {
  assert.deepEqual(await raceEachCase((id) => `/${id}`, { year: 2080 }), []);
});

test('Anhang ersetzen: PUT /:id an einer Serie prueft das Recht nach dem Hochladen erneut (#1358)', async () => {
  assert.deepEqual(await raceEachCase((id) => `/${id}`, { recurrence_rule: 'FREQ=DAILY;COUNT=5', year: 2083 }), []);
});

test('Anhang ersetzen: ein Vorkommen prueft das Recht nach dem Hochladen erneut (#1358)', async () => {
  assert.deepEqual(await raceEachCase((id, y) => `/${id}/occurrences/${y}-01-03`,
    { recurrence_rule: 'FREQ=DAILY;COUNT=5', year: 2086 }), []);
});

test('Anhang ersetzen: dieses und folgende Vorkommen pruefen das Recht nach dem Hochladen erneut (#1358)', async () => {
  assert.deepEqual(await raceEachCase((id, y) => `/${id}/occurrences/${y}-01-03/following`,
    { recurrence_rule: 'FREQ=DAILY;COUNT=5', year: 2089 }), []);
});

// ════════════════════════════════════════════════════════════════════════════════
// Farb-Heilung (#1270): eine lokale Farbwahl nimmt den Termin aus dem Schnappschuss
// ════════════════════════════════════════════════════════════════════════════════

test('Farb-Heilung: umgefaerbt und exakt zurueckgefaerbt bleibt die Farbe, auch wenn der Server COLOR verwirft (#1270)', async () => {
  const { sync } = await import('../server/services/caldav-sync.js');
  const CAL = 'https://dav.example/heal-legacy/';
  const LEGACY = '#4A90E2';
  const UID_LEGACY = 'legacy-heal-1@test';
  const account = () => {
    db.prepare("INSERT INTO caldav_accounts (id, name, caldav_url, username, password) VALUES (70, 'Heal', 'https://dav.example/', 'heal', 'p')").run();
    db.prepare(`INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, calendar_color, enabled)
                VALUES (70, ?, 'Alt', ?, 1)`).run(CAL, LEGACY);
  };
  const vevent = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${UID_LEGACY}`, 'SUMMARY:Alt',
    'DTSTART:20350310T090000Z', 'DTEND:20350310T100000Z', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const client = (objects) => async () => ({
    fetchCalendars: async () => [{ url: CAL, displayName: 'Alt', components: ['VEVENT'] }],
    fetchCalendarObjects: async () => objects,
    createCalendarObject: async () => ({}),
  });

  account();
  const refId = db.prepare(`INSERT INTO external_calendars (source, external_id, name, color)
                            VALUES ('caldav', ?, 'Alt', ?) RETURNING id`).get(CAL, LEGACY).id;
  const id = insertEvent({ title: 'Altlast', external_source: 'caldav', calendar_ref_id: refId, color: LEGACY, user_modified: 1 });
  db.prepare(`UPDATE calendar_events SET external_calendar_id = ?, color_modified = 1, created_at = '2020-01-01T00:00:00Z'
              WHERE id = ?`).run(UID_LEGACY, id);
  try {
    // Erster Lauf: die Frist beginnt, der Kalender antwortet leer - die Zeile
    // steht im Schnappschuss, ungeheilt.
    await sync({ createClient: client([]) });
    assert.ok(Object.hasOwn(JSON.parse(db.prepare("SELECT value FROM sync_config WHERE key = 'caldav_legacy_color_heal_snapshot_70'").get().value), String(id)),
      'Vorbedingung: die Zeile steht im Schnappschuss');

    // Ohne Konto gibt es keinen Ausgang: die Wahl erreicht den Server nie.
    db.prepare('DELETE FROM caldav_accounts WHERE id = 70').run();
    assert.equal((await call('PUT', `/${id}`, { body: { color: '#3CA368' } })).status, 200);
    assert.equal((await call('PUT', `/${id}`, { body: { color: LEGACY } })).status, 200);
    account();

    await sync({ createClient: client([{ url: `${CAL}legacy.ics`, data: vevent }]) });
    assert.equal(db.prepare('SELECT color FROM calendar_events WHERE id = ?').get(id).color, LEGACY);
  } finally {
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
    db.prepare('DELETE FROM caldav_accounts WHERE id = 70').run();
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'caldav_legacy_color_heal_%'").run();
  }
});

test('Farb-Heilung: eine Bearbeitung ohne Farbwechsel laesst den Schnappschuss stehen (#1270)', async () => {
  const id = insertEvent({ title: 'Nur Titel', external_source: 'caldav', color: '#4A90E2', user_modified: 1 });
  db.prepare("UPDATE calendar_events SET external_calendar_id = 'legacy-heal-2@test' WHERE id = ?").run(id);
  db.prepare("INSERT INTO sync_config (key, value) VALUES ('caldav_legacy_color_heal_snapshot_71', ?)")
    .run(JSON.stringify({ [id]: '#4a90e2' }));
  try {
    assert.equal((await call('PUT', `/${id}`, { body: { title: 'Nur Titel neu', color: '#4a90e2' } })).status, 200);
    assert.deepEqual(JSON.parse(db.prepare("SELECT value FROM sync_config WHERE key = 'caldav_legacy_color_heal_snapshot_71'").get().value),
      { [id]: '#4a90e2' });
  } finally {
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'caldav_legacy_color_heal_%'").run();
  }
});

test('Farb-Heilung: die Vormerkliste nimmt nur Termine von vor dem Fix auf (#1442)', async () => {
  // Ein Schnappschuss nimmt ohnehin nur Zeilen von vor Migration 166 auf. Eine
  // juengere Zeile auf der Vormerkliste liesse sie nur wachsen, und jede
  // Umfaerbung laese und schriebe die ganze Liste neu.
  const cutoff = db.prepare('SELECT applied_at FROM schema_migrations WHERE version = 166').get().applied_at;
  const fresh = insertEvent({ title: 'Neu', external_source: 'caldav', color: '#4A90E2', user_modified: 1 });
  const old = insertEvent({ title: 'Alt', external_source: 'caldav', color: '#4A90E2', user_modified: 1 });
  db.prepare("UPDATE calendar_events SET created_at = datetime(?, '+1 day') WHERE id = ?").run(cutoff, fresh);
  db.prepare("UPDATE calendar_events SET created_at = '2020-01-01 00:00:00' WHERE id = ?").run(old);
  const chosen = () => db.prepare("SELECT value FROM sync_config WHERE key = 'caldav_legacy_color_heal_chosen'").get()?.value;
  try {
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'caldav_legacy_color_heal_%'").run();
    assert.equal((await call('PUT', `/${fresh}`, { body: { color: '#3CA368' } })).status, 200);
    assert.equal(chosen(), undefined, 'eine Zeile nach dem Fix kommt nicht auf die Liste');

    assert.equal((await call('PUT', `/${old}`, { body: { color: '#3CA368' } })).status, 200);
    assert.deepEqual(JSON.parse(chosen()), [old], 'eine Altzeile schon');

    // Stand von vor #1442: die Liste traegt auch juengere Zeilen. Die naechste
    // Wahl an einer Altzeile raeumt sie mit ab.
    db.prepare("UPDATE sync_config SET value = ? WHERE key = 'caldav_legacy_color_heal_chosen'")
      .run(JSON.stringify([old, fresh]));
    assert.equal((await call('PUT', `/${old}`, { body: { color: '#E24A4A' } })).status, 200);
    assert.deepEqual(JSON.parse(chosen()), [old]);
  } finally {
    db.prepare('DELETE FROM calendar_events WHERE id IN (?, ?)').run(fresh, old);
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'caldav_legacy_color_heal_%'").run();
  }
});

test('Farb-Heilung: der Schnappschuss eines Kontos faellt mit dem Ende seiner Frist, der Fristbeginn bleibt (#1442)', async () => {
  const id = insertEvent({ title: 'Frist vorbei', external_source: 'caldav', color: '#4A90E2', user_modified: 1 });
  const ended = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
  const running = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
  const value = (key) => db.prepare('SELECT value FROM sync_config WHERE key = ?').get(key)?.value;
  db.prepare(`INSERT INTO sync_config (key, value) VALUES
      ('caldav_legacy_color_heal_since_72', ?), ('caldav_legacy_color_heal_snapshot_72', ?),
      ('caldav_legacy_color_heal_since_73', 'never'), ('caldav_legacy_color_heal_snapshot_73', ?),
      ('caldav_legacy_color_heal_since_74', ?), ('caldav_legacy_color_heal_snapshot_74', ?)`)
    .run(ended, JSON.stringify({ [id]: '#4a90e2', 1: '#4a90e2' }), JSON.stringify({ 1: '#4a90e2' }),
      running, JSON.stringify({ [id]: '#4a90e2', 1: '#4a90e2' }));
  try {
    assert.equal((await call('PUT', `/${id}`, { body: { color: '#3CA368' } })).status, 200);
    assert.equal(value('caldav_legacy_color_heal_snapshot_72'), undefined, 'Frist abgelaufen');
    assert.equal(value('caldav_legacy_color_heal_snapshot_73'), undefined, 'Heilung aus');
    assert.deepEqual(JSON.parse(value('caldav_legacy_color_heal_snapshot_74')), { 1: '#4a90e2' }, 'laufende Frist');
    // Ohne den Fristbeginn finge die Frist mit dem naechsten Lauf neu an.
    assert.equal(value('caldav_legacy_color_heal_since_72'), ended);
    assert.equal(value('caldav_legacy_color_heal_since_73'), 'never');
    assert.equal(value('caldav_legacy_color_heal_since_74'), running);
  } finally {
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'caldav_legacy_color_heal_%'").run();
  }
});

test('Farb-Heilung: eine Farbwahl vor dem ersten Heil-Lauf kommt nicht in den Schnappschuss (#1270)', async () => {
  // Ein Konto legt den Schnappschuss erst bei seinem ersten Heil-Lauf an -
  // fuer ein neu angelegtes oder umgehaengtes Konto erst beim naechsten Takt.
  // Eine Wahl davor darf dort nicht als Altlast landen.
  const { sync } = await import('../server/services/caldav-sync.js');
  const CAL = 'https://dav.example/heal-early/';
  const CAL2 = 'https://dav.example/heal-early-2/';
  const LEGACY = '#4A90E2';
  const CHOSEN = '#3CA368';
  const UID_EARLY = 'legacy-heal-early@test';
  const refId = db.prepare(`INSERT INTO external_calendars (source, external_id, name, color)
                            VALUES ('caldav', ?, 'Frueh', ?) RETURNING id`).get(CAL, LEGACY).id;
  const id = insertEvent({ title: 'Frueh', external_source: 'caldav', calendar_ref_id: refId, color: LEGACY, user_modified: 1 });
  db.prepare(`UPDATE calendar_events SET external_calendar_id = ?, color_modified = 1, created_at = '2020-01-01T00:00:00Z'
              WHERE id = ?`).run(UID_EARLY, id);
  try {
    // Noch kein Konto, also weder Schnappschuss noch Ausgang: gewaehlt wird
    // die Farbe des anderen Kalenders.
    assert.equal((await call('PUT', `/${id}`, { body: { color: CHOSEN } })).status, 200);

    db.prepare("INSERT INTO caldav_accounts (id, name, caldav_url, username, password) VALUES (71, 'Frueh', 'https://dav.example/', 'early', 'p')").run();
    db.prepare(`INSERT INTO caldav_calendar_selection (account_id, calendar_url, calendar_name, calendar_color, enabled)
                VALUES (71, ?, 'Frueh', ?, 1), (71, ?, 'Frueh 2', ?, 0)`).run(CAL, LEGACY, CAL2, CHOSEN);
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${UID_EARLY}`, 'SUMMARY:Frueh',
      'DTSTART:20350310T090000Z', 'DTEND:20350310T100000Z', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    await sync({ createClient: async () => ({
      fetchCalendars: async () => [CAL, CAL2].map((url) => ({ url, displayName: url, components: ['VEVENT'] })),
      fetchCalendarObjects: async ({ calendar }) => (calendar.url === CAL ? [{ url: `${CAL}early.ics`, data: ics }] : []),
      createCalendarObject: async () => ({}),
    }) });
    assert.equal(db.prepare('SELECT color FROM calendar_events WHERE id = ?').get(id).color, CHOSEN);
  } finally {
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
    db.prepare('DELETE FROM caldav_accounts WHERE id = 71').run();
    db.prepare("DELETE FROM sync_config WHERE key LIKE 'caldav_legacy_color_heal_%'").run();
  }
});

// ════════════════════════════════════════════════════════════════════════════
// Ein Termin aus einem fremden, ungeteilten ICS-Abo - per Kennung
// ════════════════════════════════════════════════════════════════════════════
//
// Die Liste, die Suche und `/upcoming` ziehen den Abo-Filter seit jeher: ein
// ICS-Termin erscheint nur aus einem geteilten oder eigenen Abo. Die Wege, die
// eine Kennung aus dem Pfad nehmen, fragten nur die Zeilen-Sichtbarkeit - und
// die steht bei einem importierten Termin auf `all`.
test('ICS-Termin aus fremdem ungeteiltem Abo: per Kennung weder lesbar noch aenderbar', async () => {
  const missing = await call('GET', '/999999', { actor: TOM });
  assert.equal(missing.status, 404);

  const subId = db.prepare(
    "INSERT INTO ics_subscriptions (name, url, color, created_by, shared) VALUES ('Marias Abo','https://x/priv.ics','#112233',?,0)",
  ).run(MARIA.id).lastInsertRowid;
  const single = insertEvent({ title: 'ABO-GEHEIM', start_datetime: '2043-02-03T09:00', external_source: 'ics', subscription_id: subId, created_by: MARIA.id });
  const series = insertEvent({ title: 'ABO-GEHEIM-SERIE', start_datetime: '2043-02-03T09:00', recurrence_rule: 'FREQ=DAILY', external_source: 'ics', subscription_id: subId, created_by: MARIA.id });
  const before = () => db.prepare('SELECT id, title, user_modified FROM calendar_events WHERE subscription_id = ? ORDER BY id').all(subId);
  const untouched = before();
  const exdates = () => db.prepare('SELECT COUNT(*) AS n FROM calendar_event_exceptions WHERE event_id = ?').get(series).n;

  // Die Voraussetzung: in der Liste steht er fuer Tom nicht.
  const listed = await call('GET', '/?from=2043-02-01&to=2043-02-05', { actor: TOM });
  assert.ok(!JSON.stringify(listed.body).includes('ABO-GEHEIM'), 'die Liste zeigt den Termin');

  for (const viewer of [TOM, ADMIN]) {
    const who = viewer === ADMIN ? 'Admin' : 'Mitglied';
    const read = await call('GET', `/${single}`, { actor: viewer });
    assert.equal(read.status, 404, `${who}: GET /:id`);
    assert.deepEqual(read.body, missing.body, `${who}: die Antwort verraet den Termin`);
    assert.equal((await call('PUT', `/${single}`, { actor: viewer, body: { title: 'uebernommen' } })).status, 404, `${who}: PUT /:id`);
    assert.equal((await call('DELETE', `/${single}`, { actor: viewer })).status, 404, `${who}: DELETE /:id`);
    assert.equal((await call('POST', `/${series}/exceptions`, { actor: viewer, body: { date: '2043-02-04' } })).status, 404, `${who}: POST /:id/exceptions`);
    assert.equal((await call('PUT', `/${series}/occurrences/2043-02-04T09:00`, { actor: viewer, body: { title: 'x' } })).status, 404, `${who}: PUT occurrence`);
    assert.equal((await call('DELETE', `/${series}/occurrences/2043-02-04T09:00`, { actor: viewer })).status, 404, `${who}: DELETE occurrence`);
  }
  assert.deepEqual(before(), untouched, 'ein fremder Aufruf hat den Termin veraendert');
  assert.equal(exdates(), 0, 'ein fremder Aufruf hat eine Ausnahme geschrieben');

  // Die Eigentuemerin des Abos liest ihren Termin.
  const own = await call('GET', `/${single}`, { actor: MARIA });
  assert.equal(own.status, 200);
  assert.equal(own.body.data.title, 'ABO-GEHEIM');

  // Geteilt: derselbe Termin ist fuer alle da.
  db.prepare('UPDATE ics_subscriptions SET shared = 1 WHERE id = ?').run(subId);
  assert.equal((await call('GET', `/${single}`, { actor: TOM })).status, 200);

  db.prepare('DELETE FROM calendar_events WHERE subscription_id = ?').run(subId);
  db.prepare('DELETE FROM ics_subscriptions WHERE id = ?').run(subId);
});

// ════════════════════════════════════════════════════════════════════════════════
// #1607 (9): ein Serienende VOR dem Start
// ════════════════════════════════════════════════════════════════════════════════
// `rrule()` prueft nur die Form der Regel, und die ist bei UNTIL=20910930 ab dem
// 2. Oktober einwandfrei. Die Regel "Ende nicht vor dem Start" gehoert trotzdem
// NICHT in den geteilten Validator: Aufgaben und Budget rufen ihn ebenfalls,
// und er kennt gar kein Startdatum. Sie steht in den Schreibrouten des
// Kalenders - und nur dort, wo die Anfrage die Serie anfasst, damit eine
// eingelesene Fremdserie mit so einer Regel bearbeitbar bleibt.

const ENDET_VORHER = 'FREQ=DAILY;UNTIL=20910930T235959Z';

test('POST / - ein Serienende vor dem Start wird abgelehnt (#1607)', async () => {
  const r = await call('POST', '/', {
    body: { title: 'ENDE-VOR-START', start_datetime: '2091-10-02T09:00', recurrence_rule: ENDET_VORHER },
  });
  assert.equal(r.status, 400, `erwartet 400, bekommen ${r.status}`);
  assert.match(String(r.body?.error ?? ''), /ends before the start date/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM calendar_events WHERE title = 'ENDE-VOR-START'").get().n, 0);
});

test('POST / - ein Serienende AM Starttag bleibt erlaubt (#1607)', async () => {
  // Die Grenze: derselbe Tag ist eine Serie mit genau einem Vorkommen.
  const r = await call('POST', '/', {
    body: { title: 'ENDE-AM-START', start_datetime: '2091-10-02T09:00', recurrence_rule: 'FREQ=DAILY;UNTIL=20911002T235959Z' },
  });
  assert.equal(r.status, 201, `erwartet 201, bekommen ${r.status}`);
  db.prepare('DELETE FROM calendar_events WHERE id = ?').run(r.body.data.id);
});

test('PUT /:id - Regel oder Start so aendern, dass das Ende vor dem Start liegt, wird abgelehnt (#1607)', async () => {
  const angelegt = await call('POST', '/', {
    body: { title: 'ENDE-PUT', start_datetime: '2091-09-20T09:00', recurrence_rule: ENDET_VORHER },
  });
  assert.equal(angelegt.status, 201, 'vom 20. bis zum 30. September ist eine gueltige Serie');
  const id = angelegt.body.data.id;
  try {
    const startDahinter = await call('PUT', `/${id}`, { body: { start_datetime: '2091-10-02T09:00' } });
    assert.equal(startDahinter.status, 400, 'der Start wandert hinter das Ende');
    assert.match(String(startDahinter.body?.error ?? ''), /ends before the start date/);

    const endeDavor = await call('PUT', `/${id}`, { body: { recurrence_rule: 'FREQ=DAILY;UNTIL=20910915T235959Z' } });
    assert.equal(endeDavor.status, 400, 'das Ende wandert vor den Start');

    const zeile = db.prepare('SELECT start_datetime, recurrence_rule FROM calendar_events WHERE id = ?').get(id);
    assert.match(zeile.start_datetime, /^2091-09-20/);
    assert.equal(zeile.recurrence_rule, ENDET_VORHER);
  } finally {
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
  }
});

test('PUT /:id - eine Bestandsserie mit Ende vor dem Start bleibt bearbeitbar (#1607)', async () => {
  // Am Guard vorbei in die Zeile, wie es ICS-Import und CalDAV-Sync tun. Das
  // Formular schickt Start UND Regel bei jedem Speichern mit - geprueft werden
  // deshalb die Werte, nicht die Anwesenheit der Felder.
  const id = insertEvent({ title: 'FREMD-ENDE-VOR-START', start_datetime: '2091-10-02T09:00', recurrence_rule: ENDET_VORHER });
  try {
    const nurTitel = await call('PUT', `/${id}`, {
      body: { title: 'Neuer Titel', start_datetime: '2091-10-02T09:00', recurrence_rule: ENDET_VORHER },
    });
    assert.equal(nurTitel.status, 200, `ein Titel-Edit darf nicht scheitern, bekommen ${nurTitel.status}`);
    assert.equal(nurTitel.body.data.title, 'Neuer Titel');
  } finally {
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
  }
});

test('PUT /:id - ein Termin mit eigener Zone: geraten wird nicht, aber ein Ende klar vor dem Start faellt auf (#1607)', async () => {
  // 31. Januar 20:00 in New York steht als 1. Februar 01:00 UTC in der Zeile.
  // Welcher der beiden Tage "der Starttag" ist, haengt an der Lesart - dazwischen
  // wird deshalb nicht geurteilt. Ein Ende vor BEIDEN ist in jeder Lesart ein
  // Widerspruch (Review an PR #1618).
  const id = insertEvent({ title: 'ZONE-ENDE', start_datetime: '2091-02-01T01:00:00Z', recurrence_rule: 'RRULE:FREQ=DAILY' });
  db.prepare("UPDATE calendar_events SET tzid = 'America/New_York' WHERE id = ?").run(id);
  try {
    const klarDavor = await call('PUT', `/${id}`, { body: { recurrence_rule: 'FREQ=DAILY;UNTIL=20910115T235959Z' } });
    assert.equal(klarDavor.status, 400, `ein Ende zwei Wochen vor dem Start: ${klarDavor.status}`);
    assert.match(String(klarDavor.body?.error ?? ''), /ends before the start date/);

    const dazwischen = await call('PUT', `/${id}`, { body: { recurrence_rule: 'FREQ=DAILY;UNTIL=20910131T235959Z' } });
    assert.equal(dazwischen.status, 200, `zwischen Ortstag und UTC-Tag wird nicht geraten: ${dazwischen.status}`);

    // Und der Bestand: dieselbe Zeile mit einer Regel, die klar vorher endet,
    // am Guard vorbei geschrieben - ein Titel-Edit geht durch.
    db.prepare('UPDATE calendar_events SET recurrence_rule = ? WHERE id = ?').run('RRULE:FREQ=DAILY;UNTIL=20910115T235959Z', id);
    const nurTitel = await call('PUT', `/${id}`, {
      body: { title: 'Neuer Titel', recurrence_rule: 'RRULE:FREQ=DAILY;UNTIL=20910115T235959Z' },
    });
    assert.equal(nurTitel.status, 200, `Titel-Edit am Bestand: ${nurTitel.status}`);
  } finally {
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
  }
});

test('PUT /:id - ein Instant ohne eigene Zone: der Tag des Formulars ist keine Startaenderung (#1607)', async () => {
  // Ein synchronisierter Termin liegt als `...Z` in der Zeile, das Formular
  // schickt denselben Zeitpunkt als Wanduhrzeit des Haushalts. In Tokio ist
  // 20:00Z am 1. Oktober der 2. Oktober 05:00 - der rohe Textvergleich hielt
  // das fuer einen verschobenen Start und wies den Titel-Edit ab.
  const previousZone = db.prepare("SELECT value FROM sync_config WHERE key = 'household_timezone'").get()?.value;
  db.prepare(`INSERT INTO sync_config (key, value) VALUES ('household_timezone', 'Asia/Tokyo')
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run();
  const id = insertEvent({ title: 'INSTANT-ENDE', start_datetime: '2091-10-01T20:00:00Z', recurrence_rule: 'RRULE:FREQ=DAILY;UNTIL=20910930T235959Z' });
  try {
    const nurTitel = await call('PUT', `/${id}`, {
      body: { title: 'Neuer Titel', start_datetime: '2091-10-02T05:00', recurrence_rule: 'RRULE:FREQ=DAILY;UNTIL=20910930T235959Z' },
    });
    assert.equal(nurTitel.status, 200, `Titel-Edit: ${nurTitel.status} ${JSON.stringify(nurTitel.body?.error ?? '')}`);

    const verschoben = await call('PUT', `/${id}`, {
      body: { start_datetime: '2091-10-05T05:00', recurrence_rule: 'RRULE:FREQ=DAILY;UNTIL=20910930T235959Z' },
    });
    assert.equal(verschoben.status, 400, `ein wirklich verschobener Start: ${verschoben.status}`);
  } finally {
    db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
    if (previousZone === undefined) db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
    else db.prepare("UPDATE sync_config SET value = ? WHERE key = 'household_timezone'").run(previousZone);
  }
});

test('PUT /:id - a series stored in UTC keeps the days the household sees (#4186)', async () => {
  const previousZone = /** @type {any} */ (db.prepare("SELECT value FROM sync_config WHERE key = 'household_timezone'").get())?.value;
  const setZone = (/** @type {string} */ zone) => db.prepare(`INSERT INTO sync_config (key, value) VALUES ('household_timezone', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(zone);
  const stored = (/** @type {number} */ id) => /** @type {any} */ (db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id));
  const dates = (/** @type {number} */ id) => db.prepare('SELECT exception_date FROM calendar_event_exceptions WHERE event_id = ? ORDER BY 1')
    .all(id).map((/** @type {any} */ row) => row.exception_date);
  // What the household reads: day and time of every occurrence that is neither deleted nor changed.
  const seen = (/** @type {number} */ id, /** @type {string} */ zone) => expandRecurringEvents([stored(id)], '2026-01-01', '2027-06-30', /** @type {any} */ (loadEventExceptions(db, [id])),
    { householdZone: zone }).map((/** @type {any} */ row) => comparableEventTime(row.start_datetime, Boolean(row.all_day), zone));
  /** @type {any[]} */
  const ids = [];
  const series = (/** @type {object} */ fields) => { ids.push(insertEvent({ title: 'UTC-SERIE', ...fields })); return ids.at(-1); };
  const send = /** @type {any} */ (call);
  const NY = 'America/New_York';
  try {
    setZone(NY);
    // [stored start, rule, rule afterwards: null where the change is refused]. January 2 2026, 00:30Z is Thursday 19:30 in New York.
    /** @type {[string, string, string | null][]} */
    const cases = [
      ['2026-01-02T00:30:00Z', 'FREQ=WEEKLY;BYDAY=FR;COUNT=3', 'FREQ=WEEKLY;BYDAY=TH;COUNT=3'],
      ['2026-01-02T00:30:00Z', 'RRULE:FREQ=WEEKLY;BYDAY=SU,FR;UNTIL=20260131', 'RRULE:FREQ=WEEKLY;BYDAY=SA,TH;UNTIL=20260130'],
      // Ends before the occurrence of that day, and after it.
      ['2026-01-02T00:30:00Z', 'FREQ=WEEKLY;BYDAY=FR;UNTIL=20260116T002959Z', 'FREQ=WEEKLY;BYDAY=TH;UNTIL=20260114'],
      ['2026-01-02T00:30:00Z', 'FREQ=WEEKLY;BYDAY=FR;UNTIL=20260116T003000Z', 'FREQ=WEEKLY;BYDAY=TH;UNTIL=20260115'],
      ['2026-01-02T00:30:00Z', 'FREQ=WEEKLY;INTERVAL=2;COUNT=4', 'FREQ=WEEKLY;INTERVAL=2;COUNT=4'],
      ['2026-01-02T00:30:00Z', 'FREQ=DAILY;UNTIL=20260105', 'FREQ=DAILY;UNTIL=20260104'],
      ['2026-01-30T00:30:00Z', 'FREQ=MONTHLY;COUNT=4', null],
      ['2026-01-16T00:30:00Z', 'FREQ=MONTHLY;COUNT=4', 'FREQ=MONTHLY;COUNT=4'],
      ['2026-01-02T00:30:00Z', 'FREQ=MONTHLY;BYDAY=1FR', null],
      ['2026-02-01T00:30:00Z', 'FREQ=MONTHLY;BYMONTHDAY=-1', null],
    ];
    for (const [start, rule, after] of cases) {
      const id = series({ start_datetime: start, end_datetime: start.replace('00:30', '01:00'), recurrence_rule: rule });
      const before = /** @type {string[]} */ (seen(id, NY));
      const day = String(comparableEventTime(start, false, NY)).slice(0, 10);
      const body = { title: 'Neu', start_datetime: `${day}T19:30`, end_datetime: `${day}T21:00`, recurrence_rule: rule };
      const res = await send('PUT', `/${id}`, { body });
      if (after) {
        assert.equal(res.status, 200, `${rule}: ${JSON.stringify(res.body)}`);
        assert.equal(stored(id).recurrence_rule, after);
        assert.deepEqual(seen(id, NY), before.map((/** @type {string} */ at) => `${at.slice(0, 10)}T19:30`), rule);
        continue;
      }
      assert.equal(res.status, 400, rule);
      assert.equal(res.body.reason, 'calendar_series_days_would_move');
      assert.deepEqual([stored(id).title, stored(id).recurrence_rule], ['UTC-SERIE', rule], 'nothing is written');
      // The form sends the times with every save: with the same ones, the title alone still changes.
      const title = await send('PUT', `/${id}`, { body: { ...body, end_datetime: `${day}T20:00` } });
      assert.equal(title.status, 200, `${rule}: ${JSON.stringify(title.body)}`);
      assert.deepEqual([stored(id).title, stored(id).start_datetime], ['Neu', start]);
      assert.deepEqual(seen(id, NY), before);
    }

    // A deleted and a changed occurrence move along, on both ways of saving.
    const kept = series({ start_datetime: '2026-01-02T00:30:00Z', recurrence_rule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=4' });
    db.prepare('INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)').run(kept, '2026-01-09T00:30:00Z');
    assert.equal((await send('PUT', `/${kept}`, { body: { start_datetime: '2026-01-01T18:00' } })).status, 200);
    assert.deepEqual(dates(kept), ['2026-01-08T18:00:00']);
    assert.deepEqual(seen(kept, NY), ['2026-01-01T18:00', '2026-01-15T18:00', '2026-01-22T18:00']);

    const changed = series({ start_datetime: '2026-01-02T00:30:00Z', recurrence_rule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=3' });
    ids.push(insertEvent({
      title: 'Anders', start_datetime: '2026-01-09T00:30:00Z', recurrence_parent_id: changed,
      recurrence_id: '2026-01-09T00:30:00Z', overridden_fields: '["title"]',
    }));
    const child = ids.at(-1);
    db.prepare('INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)').run(changed, '2026-01-09T00:30:00Z');
    const both = await send('PUT', `/${changed}`, { body: { start_datetime: '2026-01-01T18:00' } });
    assert.equal(both.status, 200, JSON.stringify(both.body));
    assert.deepEqual([stored(child).recurrence_id, stored(child).start_datetime, stored(child).title],
      ['2026-01-08T18:00:00', '2026-01-08T18:00', 'Anders']);
    assert.deepEqual(seen(changed, NY), ['2026-01-01T18:00', '2026-01-15T18:00']);

    // As an all-day series the same days, and a rule the caller changed stays as it was sent.
    const allDay = series({ start_datetime: '2026-01-02T00:30:00Z', recurrence_rule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=2' });
    assert.equal((await send('PUT', `/${allDay}`, { body: { all_day: true, start_datetime: '2026-01-01' } })).status, 200);
    assert.deepEqual(seen(allDay, NY), ['2026-01-01', '2026-01-08']);
    const chosen = series({ start_datetime: '2026-01-02T00:30:00Z', recurrence_rule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=2' });
    assert.equal((await send('PUT', `/${chosen}`, {
      body: { start_datetime: '2026-01-01T19:30', recurrence_rule: 'FREQ=WEEKLY;BYDAY=TH;COUNT=3' },
    })).status, 200);
    assert.deepEqual(seen(chosen, NY), ['2026-01-01T19:30', '2026-01-08T19:30', '2026-01-15T19:30']);

    // East of UTC the day is a later one: Thursday 23:30Z is Friday 08:30 in Tokyo.
    setZone('Asia/Tokyo');
    const east = series({ start_datetime: '2026-01-01T23:30:00Z', recurrence_rule: 'FREQ=WEEKLY;BYDAY=TH,SA;COUNT=3' });
    assert.equal((await send('PUT', `/${east}`, { body: { start_datetime: '2026-01-02T09:00' } })).status, 200);
    assert.equal(stored(east).recurrence_rule, 'FREQ=WEEKLY;BYDAY=FR,SU;COUNT=3');
    assert.deepEqual(seen(east, 'Asia/Tokyo'), ['2026-01-02T09:00', '2026-01-04T09:00', '2026-01-09T09:00']);

    // A series with a zone of its own is still counted in that zone.
    const zoned = series({ start_datetime: '2026-01-02T00:30:00Z', recurrence_rule: 'FREQ=WEEKLY;BYDAY=TH;COUNT=2' });
    db.prepare('UPDATE calendar_events SET tzid = ? WHERE id = ?').run(NY, zoned);
    assert.equal((await send('PUT', `/${zoned}`, { body: { start_datetime: '2026-01-02T10:00' } })).status, 200);
    assert.equal(stored(zoned).recurrence_rule, 'FREQ=WEEKLY;BYDAY=TH;COUNT=2');
  } finally {
    for (const id of ids.reverse()) db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id);
    if (previousZone === undefined) db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
    else setZone(previousZone);
  }
});

test('POST /import - eine eingelesene Serie mit Ende vor dem Start scheitert nicht (#1607)', async () => {
  // Fremde Daten sind, wie sie sind. Der Import lehnt nicht ab, was ein anderer
  // Kalender so geschrieben hat.
  const ics = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:until-before-start@test',
    'SUMMARY:FREMDSERIE-ENDE-VOR-START', 'DTSTART:20911002T090000Z', 'DTEND:20911002T100000Z',
    'RRULE:FREQ=DAILY;UNTIL=20910930T235959Z', 'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  const res = await call('POST', '/import', { actor: ADMIN, body: { ics } });
  assert.equal(res.status, 201, `der Import darf nicht scheitern, bekommen ${res.status}: ${JSON.stringify(res.body)}`);
  // Der Status allein reicht nicht: ein Import, der den Termin still
  // ueberspringt, antwortet genauso mit 201.
  assert.equal(res.body.data.imported, 1, `der Termin muss ankommen: ${JSON.stringify(res.body.data)}`);
  const zeile = db.prepare("SELECT recurrence_rule FROM calendar_events WHERE title = 'FREMDSERIE-ENDE-VOR-START'").get();
  assert.match(String(zeile?.recurrence_rule ?? ''), /UNTIL=20910930/, 'die Regel steht in der Zeile, wie sie kam');
  db.prepare("DELETE FROM calendar_events WHERE title = 'FREMDSERIE-ENDE-VOR-START'").run();
});

test('following - ein Nachfolger, dessen Regel vor seinem Start endet, wird abgelehnt (#1607)', async () => {
  const seriesId = insertEvent({ title: 'ENDE-FOLGESERIE', start_datetime: '2091-09-20T09:00:00', recurrence_rule: 'FREQ=DAILY' });
  try {
    const response = await call('PUT', `/${seriesId}/occurrences/2091-10-02/following`, {
      body: { recurrence_rule: ENDET_VORHER },
    });
    assert.equal(response.status, 400, `erwartet 400, bekommen ${response.status}: ${JSON.stringify(response.body)}`);
    assert.equal(db.prepare('SELECT recurrence_rule FROM calendar_events WHERE id = ?').get(seriesId).recurrence_rule, 'FREQ=DAILY');
  } finally {
    db.prepare("DELETE FROM calendar_events WHERE title = 'ENDE-FOLGESERIE'").run();
  }
});

test('POST /:id/reset: ein Termin, den die Person nicht sieht, ist 404 - nicht 403 oder 400', async () => {
  // Die Route lud den Termin per Kennung und antwortete je nach Fall anders:
  // 400 fuer einen fremden PRIVATEN lokalen Termin ("nur ICS"), 403 fuer einen
  // Termin aus fremdem ungeteiltem Abo. Beides sagt, dass es die Kennung gibt -
  // und ein Admin konnte den Termin eines Abos zuruecksetzen, das er nicht sieht.
  const missing = await call('POST', '/999999/reset', { actor: TOM });
  assert.equal(missing.status, 404);

  const subId = db.prepare(
    "INSERT INTO ics_subscriptions (name, url, color, created_by, shared) VALUES ('Marias Reset-Abo','https://x/rs.ics','#112233',?,0)",
  ).run(MARIA.id).lastInsertRowid;
  const ics = insertEvent({ title: 'RESET-GEHEIM', start_datetime: '2044-02-03T09:00', external_source: 'ics', subscription_id: subId, created_by: MARIA.id, user_modified: 1 });
  const priv = insertEvent({ title: 'RESET-PRIVAT', start_datetime: '2044-02-03T09:00', created_by: MARIA.id, visibility: 'private' });
  const flag = () => db.prepare('SELECT user_modified FROM calendar_events WHERE id = ?').get(ics).user_modified;

  for (const viewer of [TOM, ADMIN]) {
    const who = viewer === ADMIN ? 'Admin' : 'Mitglied';
    for (const [label, id] of [['ungeteiltes Abo', ics], ['privater lokaler Termin', priv]]) {
      const r = await call('POST', `/${id}/reset`, { actor: viewer });
      assert.equal(r.status, 404, `${who}: ${label}`);
      assert.deepEqual(r.body, missing.body, `${who}: ${label} - die Antwort verraet den Termin`);
    }
  }
  assert.equal(flag(), 1, 'ein fremder Aufruf hat den Termin zurueckgesetzt');

  // Die Eigentuemerin des Abos setzt zurueck, und ihr eigener lokaler Termin
  // bekommt weiter die ehrliche 400.
  assert.equal((await call('POST', `/${priv}/reset`, { actor: MARIA })).status, 400);
  assert.equal((await call('POST', `/${ics}/reset`, { actor: MARIA })).status, 200);
  assert.equal(flag(), 0);

  // Geteilt: der Admin sieht den Termin und darf zuruecksetzen wie bisher,
  // ein Mitglied ohne Bezug bekommt die 403.
  db.prepare('UPDATE ics_subscriptions SET shared = 1 WHERE id = ?').run(subId);
  db.prepare('UPDATE calendar_events SET user_modified = 1 WHERE id = ?').run(ics);
  assert.equal((await call('POST', `/${ics}/reset`, { actor: TOM })).status, 403);
  assert.equal((await call('POST', `/${ics}/reset`, { actor: ADMIN })).status, 200);

  db.prepare('DELETE FROM calendar_events WHERE id IN (?, ?)').run(ics, priv);
  db.prepare('DELETE FROM ics_subscriptions WHERE id = ?').run(subId);
});

// #1909, Termine: der Server benennt jeden Fall, den ein Nutzer beim Speichern,
// Zuruecksetzen oder Loeschen erreicht, mit einem `reason`; der Text in `error`
// ist englisch und bleibt fuer API-Clients stehen.
test('die Termin-Faelle tragen einen reason und einen englischen Text (#1909)', async () => {
  const GERMAN = /[äöüß]|Termin|Kalender|Gib |Wähle|Serie |Fehler/;
  const english = (res, label) => {
    assert.equal(typeof res.body?.error, 'string', label);
    assert.doesNotMatch(res.body.error, GERMAN, `${label}: ${res.body.error}`);
  };
  const missing = 999999;
  for (const [method, route, body] of [
    ['GET', `/${missing}`, undefined],
    ['PUT', `/${missing}`, { title: 'Weg' }],
    ['DELETE', `/${missing}`, undefined],
    ['POST', `/${missing}/reset`, undefined],
    ['POST', `/${missing}/exceptions`, { recurrence_id: '2035-03-10' }],
  ]) {
    const res = await call(method, route, { body });
    assert.equal(res.status, 404, `${method} ${route}`);
    assert.equal(res.body.reason, 'calendar_event_not_found', `${method} ${route}`);
    english(res, `${method} ${route}`);
  }
  for (const [method, route] of [
    ['DELETE', `/${missing}/occurrences/2035-03-10`],
    ['DELETE', `/${missing}/occurrences/2035-03-10/following`],
    ['PUT', `/${missing}/occurrences/2035-03-10`],
  ]) {
    const res = await call(method, route, { body: method === 'PUT' ? { title: 'Weg' } : undefined });
    assert.equal(res.status, 404, `${method} ${route}`);
    assert.equal(res.body.reason, 'calendar_series_not_found', `${method} ${route}`);
    english(res, `${method} ${route}`);
  }

  // Der im Dialog gewaehlte Kalender ist inzwischen geloescht.
  const single = insertEvent({ title: 'GRUND-EINZEL', start_datetime: '2035-03-10T09:00' });
  const series = insertEvent({ title: 'GRUND-SERIE', start_datetime: '2035-03-01T09:00', recurrence_rule: 'FREQ=DAILY' });
  try {
    for (const [method, route, extra] of [
      ['POST', '/', { title: 'Neu', start_datetime: '2035-03-10T09:00' }],
      ['PUT', `/${single}`, {}],
      ['PUT', `/${series}/occurrences/2035-03-05T09:00:00/following`, {}],
    ]) {
      const res = await call(method, route, { body: { ...extra, local_calendar_id: missing } });
      assert.equal(res.status, 400, `${method} ${route}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.reason, 'calendar_selected_calendar_not_found', `${method} ${route}`);
      english(res, `${method} ${route}`);
    }
    // Eine Kennung, die keine Zahl ist, schickt nur ein Aufrufer: kein Fall.
    // Seit #2810 die 400 des Schemas, `reason: validation`.
    const malformed = await call('POST', '/', { body: { title: 'Neu', start_datetime: '2035-03-10T09:00', local_calendar_id: 'x' } });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.reason, 'validation');
    english(malformed, 'local_calendar_id x');
    // Ein leerer Titel ebenso (das Formular prueft ihn selbst).
    const untitled = await call('POST', '/', { body: { title: '', start_datetime: '2035-03-10T09:00' } });
    assert.equal(untitled.status, 400);
    assert.equal(untitled.body.reason, undefined);
    english(untitled, 'title leer');

    // Eine Wiederholung ohne ein Vorkommen (#960) und ein Ende vor dem Start (#1607).
    for (const [method, route] of [['POST', '/'], ['PUT', `/${single}`]]) {
      const none = await call(method, route, { body: {
        title: 'Leer', start_datetime: '2035-01-15T09:00', recurrence_rule: 'FREQ=MONTHLY;BYMONTHDAY=-1;UNTIL=20350120',
      } });
      assert.equal(none.status, 400, `${method}: ${JSON.stringify(none.body)}`);
      assert.equal(none.body.reason, 'calendar_series_no_occurrence', method);
      const before = await call(method, route, { body: {
        title: 'Vorher', start_datetime: '2035-01-15T09:00', recurrence_rule: 'FREQ=DAILY;UNTIL=20350110',
      } });
      assert.equal(before.status, 400, `${method}: ${JSON.stringify(before.body)}`);
      assert.equal(before.body.reason, 'calendar_series_ends_before_start', method);
    }
  } finally {
    db.prepare("DELETE FROM calendar_events WHERE title IN ('GRUND-EINZEL', 'GRUND-SERIE')").run();
  }
});

// Interne Sync-Spalten gehören nicht in die Antwort: outbound_snapshot und
// seen_on_server laufen wie feed_original durch SELECT e.* in serializeEvent.
test('GET / und GET /:id liefern outbound_snapshot und seen_on_server nicht aus', async () => {
  const ev = insertEvent({ title: 'LEAK-SYNC', start_datetime: '2036-05-10T09:00', end_datetime: '2036-05-10T10:00', created_by: MARIA.id });
  db.prepare('UPDATE calendar_events SET outbound_snapshot = ?, seen_on_server = 1 WHERE id = ?').run('{"raw":true}', ev);
  const list = await call('GET', '/?from=2036-05-01&to=2036-05-31', { actor: MARIA });
  assert.equal(list.status, 200);
  const item = list.body.data.find((e) => e.id === ev);
  assert.ok(item, 'Termin in der Liste');
  for (const key of ['outbound_snapshot', 'seen_on_server']) {
    assert.equal(key in item, false, `GET / darf ${key} nicht enthalten`);
  }
  const one = await call('GET', `/${ev}`, { actor: MARIA });
  assert.equal(one.status, 200);
  for (const key of ['outbound_snapshot', 'seen_on_server']) {
    assert.equal(key in one.body.data, false, `GET /:id darf ${key} nicht enthalten`);
  }
});

// Vorher: Zahlen in Titel, Beschreibung und Ort landeten als Text, eine Zahl als
// Titel im PUT lief auf einen 500, ein leerer Titel im PUT wurde gespeichert.
test('POST/PUT: Titel, Beschreibung und Ort muessen Text sein, ein mitgeschickter Titel darf nicht leer sein', async () => {
  const base = { title: 'Formen', start_datetime: '2040-02-01T09:00' };
  for (const extra of [{ title: 5 }, { description: 5 }, { location: 5 }]) {
    assert.equal((await call('POST', '/', { body: { ...base, ...extra } })).status, 400, `POST ${JSON.stringify(extra)}`);
  }

  const created = await call('POST', '/', { body: { ...base, description: 'Text', location: 'Ort' } });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  for (const body of [{ title: 5 }, { title: '' }, { title: null }, { description: 5 }, { location: 5 }]) {
    assert.equal((await call('PUT', `/${id}`, { body })).status, 400, `PUT ${JSON.stringify(body)}`);
  }
  const row = db.prepare('SELECT title, description, location FROM calendar_events WHERE id = ?').get(id);
  assert.deepEqual({ ...row }, { title: 'Formen', description: 'Text', location: 'Ort' });

  // Was die PWA schickt, geht weiter: null leert, ein PUT ohne Titel kuerzt eine Serie.
  const cleared = await call('PUT', `/${id}`, { body: { description: null, location: null } });
  assert.equal(cleared.status, 200);
  assert.deepEqual([cleared.body.data.description, cleared.body.data.location], [null, null]);
  assert.equal((await call('PUT', `/${id}`, { body: { recurrence_rule: null } })).status, 200);
});

// #1632: ein Termin eines nicht geteilten Abos traegt `visibility = 'all'`. Nur
// diese Angabe sagt dem Formular, dass eine Kopie privat beginnen muss. Sie
// steht an jeder Antwort, aus der die Kalenderseite einen Termin oeffnet.
test('#1632: jede Terminantwort sagt, ob das Abo des Termins geteilt ist', async () => {
  const abo = (/** @type {number} */ shared) => Number(db.prepare(
    "INSERT INTO ics_subscriptions (name, url, color, created_by, shared) VALUES (?, 'https://x.test/kopie.ics', '#FF0000', ?, ?)",
  ).run(`Kopie ${shared}`, MARIA.id, shared).lastInsertRowid);
  const subs = [abo(0), abo(1)];
  const base = { start_datetime: '2041-05-02T09:00', created_by: MARIA.id };
  const cases = /** @type {Array<[string, number | null, Record<string, unknown>]>} */ ([
    ['Kopierfall eigen', 0, { external_source: 'ics', subscription_id: subs[0] }],
    ['Kopierfall geteilt', 1, { external_source: 'ics', subscription_id: subs[1] }],
    ['Kopierfall Serie', 0, { external_source: 'ics', subscription_id: subs[0], recurrence_rule: 'FREQ=DAILY;COUNT=2' }],
    ['Kopierfall lokal', null, {}],
  ]);
  try {
    for (const [title, , extra] of cases) insertEvent({ ...base, title, ...extra });
    const list = (await call('GET', '/?from=2041-05-01&to=2041-05-04', { actor: MARIA })).body.data;
    const found = (await call('GET', '/search?q=Kopierfall', { actor: MARIA })).body.data;
    for (const [title, shared] of cases) {
      const rows = list.filter((/** @type {any} */ e) => e.title === title);
      assert.equal(rows.length, title.endsWith('Serie') ? 2 : 1, title);
      for (const row of rows) assert.equal(row.subscription_shared, shared, `Liste: ${title}`);
      assert.equal((await call('GET', `/${rows[0].id}`, { actor: MARIA })).body.data.subscription_shared, shared, `Einzeln: ${title}`);
      const hit = found.find((/** @type {any} */ e) => e.title === title);
      assert.ok(hit, `Suche findet ${title}`);
      assert.equal(hit.subscription_shared, shared, `Suche: ${title}`);
    }
    const own = list.find((/** @type {any} */ e) => e.title === 'Kopierfall eigen');
    const updated = await call('PUT', `/${own.id}`, /** @type {any} */ ({ actor: MARIA, body: { color: '#34C759' } }));
    assert.equal(updated.status, 200);
    assert.equal(updated.body.data.subscription_shared, 0, 'auch die Antwort auf eine Aenderung');
  } finally {
    db.prepare("DELETE FROM calendar_events WHERE title LIKE 'Kopierfall%'").run();
    db.prepare("DELETE FROM ics_subscriptions WHERE name LIKE 'Kopie %'").run();
  }
});

// #4021: POST and PUT reject an event whose end lies before its start (timed
// and all-day), matching isEndBeforeStart() in the calendar dialog.
test('#4021: POST and PUT reject end_datetime before start_datetime', async () => {
  const previousZone = db.prepare("SELECT value FROM sync_config WHERE key = 'household_timezone'").get()?.value;
  const previousTz = process.env.TZ;
  const setZone = (/** @type {string} */ tz) => db.prepare(
    `INSERT INTO sync_config (key, value) VALUES ('household_timezone', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(tz);
  const send = (/** @type {string} */ method, /** @type {string} */ route, /** @type {Record<string, unknown>} */ body) =>
    call(method, route, /** @type {any} */ ({ body }));
  try {
    setZone('Europe/Berlin');
    process.env.TZ = 'America/New_York';

    // Timed and all-day POST where end lies before start -> 400.
    const timedBad = await send('POST', '/', {
      title: 'EBS-timed-bad', start_datetime: '2042-03-10T10:00', end_datetime: '2042-03-10T09:00',
    });
    assert.equal(timedBad.status, 400, JSON.stringify(timedBad.body));
    assert.equal(timedBad.body.reason, 'calendar_end_before_start');
    assert.match(timedBad.body.error, /end_datetime/);

    const allDayBad = await send('POST', '/', {
      title: 'EBS-allday-bad', start_datetime: '2042-03-12', end_datetime: '2042-03-11', all_day: true,
    });
    assert.equal(allDayBad.status, 400, JSON.stringify(allDayBad.body));
    assert.equal(allDayBad.body.reason, 'calendar_end_before_start');

    const allDayZBad = await send('POST', '/', {
      title: 'EBS-allday-z-bad', start_datetime: '2042-03-12T00:00Z', end_datetime: '2042-03-11T23:00Z', all_day: true,
    });
    assert.equal(allDayZBad.status, 400, JSON.stringify(allDayZBad.body));
    assert.equal(allDayZBad.body.reason, 'calendar_end_before_start');

    const mixedBad = await send('POST', '/', {
      title: 'EBS-mixed-bad', start_datetime: '2042-03-10T10:00', end_datetime: '2042-03-09',
    });
    assert.equal(mixedBad.status, 400, JSON.stringify(mixedBad.body));
    assert.equal(mixedBad.body.reason, 'calendar_end_before_start');

    // Offsets compared in household wall time, independent of process TZ.
    // +02:00 11:00 = 09:00Z (10:00 Berlin); 09:30Z = 10:30 Berlin -> valid.
    const offsetValid = await send('POST', '/', {
      title: 'EBS-offset-ok', start_datetime: '2042-03-10T11:00+02:00', end_datetime: '2042-03-10T09:30Z',
    });
    assert.equal(offsetValid.status, 201, JSON.stringify(offsetValid.body));

    // -05:00 10:00 = 15:00Z (16:00 Berlin); 14:00Z = 15:00 Berlin -> invalid.
    const offsetBad = await send('POST', '/', {
      title: 'EBS-offset-bad', start_datetime: '2042-03-10T10:00-05:00', end_datetime: '2042-03-10T14:00Z',
    });
    assert.equal(offsetBad.status, 400, JSON.stringify(offsetBad.body));
    assert.equal(offsetBad.body.reason, 'calendar_end_before_start');

    // Valid boundaries matching isEndBeforeStart(): equal timed, equal all-day,
    // omitted/null end, all-day naive timestamps on the same day.
    for (const body of [
      { title: 'EBS-timed-eq', start_datetime: '2042-03-10T10:00', end_datetime: '2042-03-10T10:00' },
      { title: 'EBS-allday-eq', start_datetime: '2042-03-12', end_datetime: '2042-03-12', all_day: true },
      { title: 'EBS-allday-same-day', start_datetime: '2042-03-12T15:00', end_datetime: '2042-03-12T14:00', all_day: true },
      { title: 'EBS-no-end', start_datetime: '2042-03-10T10:00' },
      { title: 'EBS-null-end', start_datetime: '2042-03-10T10:00', end_datetime: null },
      { title: 'EBS-mixed-eq-day', start_datetime: '2042-03-10T10:00', end_datetime: '2042-03-10' },
    ]) {
      const ok = await send('POST', '/', body);
      assert.equal(ok.status, 201, `${body.title}: ${JSON.stringify(ok.body)}`);
    }

    // Nothing rejected was stored.
    const badCount = db.prepare("SELECT COUNT(*) AS c FROM calendar_events WHERE title LIKE 'EBS-%bad'").get().c;
    assert.equal(badCount, 0);

    // Rejection happens before staging an attachment upload.
    const docsBefore = db.prepare('SELECT COUNT(*) AS c FROM family_documents').get().c;
    const withAttachment = await send('POST', '/', {
      title: 'EBS-attach-bad',
      start_datetime: '2042-03-10T10:00',
      end_datetime: '2042-03-10T09:00',
      attachment_name: 'note.txt',
      attachment_data: `data:text/plain;base64,${Buffer.from('hello').toString('base64')}`,
    });
    assert.equal(withAttachment.status, 400, JSON.stringify(withAttachment.body));
    assert.equal(withAttachment.body.reason, 'calendar_end_before_start');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM family_documents').get().c, docsBefore);

    // Partial PUT checks against the effective stored row.
    const evRes = await send('POST', '/', {
      title: 'EBS-put-target', start_datetime: '2042-03-10T10:00', end_datetime: '2042-03-10T12:00',
    });
    assert.equal(evRes.status, 201);
    const evId = evRes.body.data.id;

    // Only end_datetime before stored start_datetime -> 400, row unchanged.
    const putEndBad = await send('PUT', `/${evId}`, { end_datetime: '2042-03-10T08:00' });
    assert.equal(putEndBad.status, 400, JSON.stringify(putEndBad.body));
    assert.equal(putEndBad.body.reason, 'calendar_end_before_start');

    // Only start_datetime after stored end_datetime -> 400, row unchanged.
    const putStartBad = await send('PUT', `/${evId}`, { start_datetime: '2042-03-10T13:00' });
    assert.equal(putStartBad.status, 400, JSON.stringify(putStartBad.body));
    assert.equal(putStartBad.body.reason, 'calendar_end_before_start');

    const stillStored = db.prepare('SELECT start_datetime, end_datetime, all_day FROM calendar_events WHERE id = ?').get(evId);
    assert.deepEqual({ ...stillStored }, {
      start_datetime: '2042-03-10T10:00',
      end_datetime: '2042-03-10T12:00',
      all_day: 0,
    });

    // Equal end on PUT is allowed, clearing end to null is allowed.
    assert.equal((await send('PUT', `/${evId}`, { end_datetime: '2042-03-10T10:00' })).status, 200);
    assert.equal((await send('PUT', `/${evId}`, { end_datetime: null })).status, 200);

    // Partial PUT toggling only all_day against a stored row:
    // Same-day inverted timestamps stored as all_day=1 stay valid while all_day=1,
    // fail if toggled to all_day=0; inverted timed row can switch to all_day=1 if same day,
    // but an earlier end day stays invalid when toggled to all_day=1.
    const legacyAllDay = insertEvent({
      title: 'EBS-legacy-allday', start_datetime: '2042-03-10T15:00', end_datetime: '2042-03-10T14:00',
      all_day: 1, created_by: ADMIN.id,
    });
    const toTimedBad = await send('PUT', `/${legacyAllDay}`, { all_day: false });
    assert.equal(toTimedBad.status, 400, JSON.stringify(toTimedBad.body));
    assert.equal(toTimedBad.body.reason, 'calendar_end_before_start');

    const legacyTimedSameDay = insertEvent({
      title: 'EBS-legacy-timed-same', start_datetime: '2042-03-10T15:00', end_datetime: '2042-03-10T14:00',
      all_day: 0, created_by: ADMIN.id,
    });
    // Title-only edit on an already-inverted row stays allowed (like #1607 series check).
    assert.equal((await send('PUT', `/${legacyTimedSameDay}`, { title: 'EBS-legacy-timed-renamed' })).status, 200);
    // A client that sends the whole event back changes no time either.
    assert.equal((await send('PUT', `/${legacyTimedSameDay}`, {
      title: 'EBS-legacy-timed-same', start_datetime: '2042-03-10T15:00', end_datetime: '2042-03-10T14:00', all_day: false,
    })).status, 200);
    // A pair that is still inverted after a change is refused.
    assert.equal((await send('PUT', `/${legacyTimedSameDay}`, { end_datetime: '2042-03-10T14:30' })).body.reason, 'calendar_end_before_start');
    // Toggling to all_day=true compares date-only -> valid.
    assert.equal((await send('PUT', `/${legacyTimedSameDay}`, { all_day: true })).status, 200);

    const legacyTimedPrevDay = insertEvent({
      title: 'EBS-legacy-timed-prev', start_datetime: '2042-03-12T10:00', end_datetime: '2042-03-11T11:00',
      all_day: 0, created_by: ADMIN.id,
    });
    const toAllDayPrevBad = await send('PUT', `/${legacyTimedPrevDay}`, { all_day: true });
    assert.equal(toAllDayPrevBad.status, 400, JSON.stringify(toAllDayPrevBad.body));
    assert.equal(toAllDayPrevBad.body.reason, 'calendar_end_before_start');

    // Stored instant (Z) compared against wall-time partial PUT in household zone.
    // 2042-03-10T10:00:00Z is 2042-03-10T11:00 in Europe/Berlin (UTC+1).
    const syncedId = insertEvent({
      title: 'EBS-synced-z', start_datetime: '2042-03-10T10:00:00Z', end_datetime: '2042-03-10T11:00:00Z',
      all_day: 0, created_by: ADMIN.id,
    });
    const wallBeforeInstant = await send('PUT', `/${syncedId}`, { end_datetime: '2042-03-10T10:30' });
    assert.equal(wallBeforeInstant.status, 400, JSON.stringify(wallBeforeInstant.body));
    assert.equal(wallBeforeInstant.body.reason, 'calendar_end_before_start');
    assert.equal((await send('PUT', `/${syncedId}`, { end_datetime: '2042-03-10T11:30' })).status, 200);

    // An inverted synced row sent back unchanged, once as the instant and once as wall time.
    const invertedInstant = insertEvent({
      title: 'EBS-synced-inverted', start_datetime: '2042-03-10T10:00:00Z', end_datetime: '2042-03-10T09:00:00Z',
      all_day: 0, created_by: ADMIN.id,
    });
    const stored = db.prepare('SELECT start_datetime, end_datetime FROM calendar_events WHERE id = ?').get(invertedInstant);
    for (const pair of [{ ...stored }, { start_datetime: '2042-03-10T11:00', end_datetime: '2042-03-10T10:00' }]) {
      const back = await send('PUT', `/${invertedInstant}`, { title: 'EBS-synced-renamed', ...pair });
      assert.equal(back.status, 200, JSON.stringify(back.body));
    }

    // Stored naive timestamp with seconds compares at minute precision (matching datetime()).
    const withSecondsId = insertEvent({
      title: 'EBS-with-seconds', start_datetime: '2042-03-10T10:00:00', end_datetime: '2042-03-10T11:00:00',
      all_day: 0, created_by: ADMIN.id,
    });
    assert.equal((await send('PUT', `/${withSecondsId}`, { end_datetime: '2042-03-10T10:00' })).status, 200);
    const secBefore = await send('PUT', `/${withSecondsId}`, { end_datetime: '2042-03-10T09:59' });
    assert.equal(secBefore.status, 400, JSON.stringify(secBefore.body));
    assert.equal(secBefore.body.reason, 'calendar_end_before_start');

    // Recurring series check remains intact when end >= start.
    const seriesBad = await send('POST', '/', {
      title: 'EBS-series-bad',
      start_datetime: '2042-03-10T10:00',
      end_datetime: '2042-03-10T11:00',
      recurrence_rule: 'FREQ=DAILY;UNTIL=20420309',
    });
    assert.equal(seriesBad.status, 400, JSON.stringify(seriesBad.body));
    assert.equal(seriesBad.body.reason, 'calendar_series_ends_before_start');
  } finally {
    db.prepare("DELETE FROM calendar_events WHERE title LIKE 'EBS-%'").run();
    if (previousZone === undefined) db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
    else setZone(previousZone);
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
});

// #4051: as in PUT (#4027), the end is checked only when the times change.
test('#4051: an occurrence stored with its end before its start can be renamed, not moved into another inversion', async () => {
  const send = (/** @type {string} */ method, /** @type {string} */ route, /** @type {Record<string, unknown>} */ body) =>
    call(method, route, /** @type {any} */ ({ body }));
  const id = (await send('POST', '/', {
    title: '4051 old', start_datetime: '2043-03-02T12:00', end_datetime: '2043-03-02T13:00', recurrence_rule: 'FREQ=DAILY',
  })).body.data.id;
  db.prepare("UPDATE calendar_events SET end_datetime = '2043-03-02T11:00' WHERE id = ?").run(id);
  for (const path of ['', '/following']) {
    const bad = await send('PUT', `/${id}/occurrences/2043-03-04${path}`, { end_datetime: '2043-03-04T10:00' });
    assert.deepEqual([bad.status, bad.body.reason], [400, 'invalid_occurrence_interval'], path);
  }
  for (const [day, path] of [['2043-03-04', ''], ['2043-03-06', '/following'], ['2043-03-02', '/following']]) {
    const renamed = await send('PUT', `/${id}/occurrences/${day}${path}`, { title: `4051 renamed ${day}` });
    assert.ok(renamed.status < 300, `${day}${path}: ${JSON.stringify(renamed.body)}`);
  }
});
