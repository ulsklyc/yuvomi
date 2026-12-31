/**
 * Modul: Reminders-Routen-Test (Härtung Coverage-Track)
 * Zweck: HTTP-Schicht von server/routes/reminders.js gegen den echten Router,
 *        die vom bestehenden test-multi-reminders.js NICHT berührt wird:
 *        GET /pending (entity_title-Join task/event/subscription/inventory_item + Fälligkeits-/
 *        dismissed-/Nutzer-Filter + Birthday-Sync-Seiteneffekt), POST/GET/PUT-
 *        Validierungspfade (400), PATCH /:id/dismiss, DELETE /:id, DELETE /?entity
 *        - jeweils mit created_by-Isolation (kein Fremdzugriff, kein Bypass).
 * Ausführen: node --test test/test-reminders-routes.js
 *
 * Netz-frei: nur In-Memory-SQLite. Keine Systemuhr-Kopplung - Fälligkeit via
 * Extremdaten (2000 immer faellig, 2099 nie), Zaehl-Invarianten je frischem Nutzer
 * gegen Akkumulation in der geteilten :memory:-DB.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import Database from 'better-sqlite3-multiple-ciphers';

process.env.DB_PATH = ':memory:';
// Der Kalender-Router (Glocke, unten) zieht die Auth-Schicht mit, die ohne
// Geheimnis nicht laedt.
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-reminders-routes-secret';

const { MIGRATIONS, _setTestDatabase } = await import('../server/db.js');
const { default: remindersRouter } = await import('../server/routes/reminders.js');
// Die Glocke in den Listen (`has_reminder`) liest dieselben Zeilen wie GET /
// und GET /all - sie wird deshalb hier gemessen, an den echten Listenrouten.
const { default: tasksRouter } = await import('../server/routes/tasks/index.ts');
const { default: calendarRouter } = await import('../server/routes/calendar.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');

// --------------------------------------------------------
// Test-DB via vollständige Migrationskette
// --------------------------------------------------------
function buildTestDb() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, description TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')))`);
  for (const m of MIGRATIONS) {
    if (typeof m.up === 'function') m.up(db); else db.exec(m.up);
    if (typeof m.afterUp === 'function') m.afterUp(db);
    db.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)').run(m.version, m.description);
  }
  return db;
}

const db = buildTestDb();
_setTestDatabase(db);
// Die volle Migrationskette schaltet Inventar, Schichtplan und Muell ab
// (Migrationen 145, 166, 198). Seit #1279 filtert /pending auch nach diesem
// Haushaltsschalter - die Suite misst aber die ANDEREN beiden Achsen (Token-Scopes
// und `access_permissions`). Mit abgeschaltetem Muell waere der waste_pickup-Fall
// unten auch dann gruen, wenn die Rechte-Achse nichts mehr filterte. Der
// Haushaltsschalter hat seine eigene Suite: test/test-disabled-module-reminders.js.
db.prepare("INSERT INTO sync_config (key, value) VALUES ('disabled_modules', '[]') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();

// --------------------------------------------------------
// Fixtures + Helfer
// --------------------------------------------------------
let userSeq = 0;
function freshUser(role = 'member') {
  userSeq += 1;
  return db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, '$2b$12$x', ?)`,
  ).run(`u${userSeq}`, `User ${userSeq}`, role).lastInsertRowid;
}

function makeTask(owner, title = 'Steuer') {
  return db.prepare(
    `INSERT INTO tasks (title, category, status, created_by) VALUES (?, 'Sonstiges', 'open', ?)`,
  ).run(title, owner).lastInsertRowid;
}
function makeEvent(owner, title = 'Zahnarzt') {
  return db.prepare(
    `INSERT INTO calendar_events (title, start_datetime, created_by) VALUES (?, '2026-05-01T10:00', ?)`,
  ).run(title, owner).lastInsertRowid;
}
function makeSubscription(owner, name = 'Netflix') {
  return db.prepare(
    `INSERT INTO budget_subscriptions (name, amount, currency, billing_cycle, next_payment_date, created_by)
     VALUES (?, 9.99, 'EUR', 'monthly', '2026-06-01', ?)`,
  ).run(name, owner).lastInsertRowid;
}
function makeInventoryItem(owner, name = 'Kühlschrank') {
  return db.prepare(
    `INSERT INTO inventory_items (name, created_by) VALUES (?, ?)`,
  ).run(name, owner).lastInsertRowid;
}
// remind_at direkt einfügen (umgeht die Route, um Fälligkeit/dismissed frei zu setzen)
function insertReminder(owner, entityType, entityId, remindAt, dismissed = 0) {
  return db.prepare(
    `INSERT INTO reminders (entity_type, entity_id, remind_at, created_by, dismissed) VALUES (?, ?, ?, ?, ?)`,
  ).run(entityType, entityId, remindAt, owner, dismissed).lastInsertRowid;
}

function readDisabledModulesConfig() {
  return db.prepare("SELECT value FROM sync_config WHERE key = 'disabled_modules'").get()?.value ?? null;
}

function writeDisabledModulesConfig(value) {
  if (value == null) {
    db.prepare("DELETE FROM sync_config WHERE key = 'disabled_modules'").run();
    return;
  }
  db.prepare(`INSERT INTO sync_config (key, value) VALUES ('disabled_modules', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(value);
}
// Anker direkt einfügen (umgeht server/services/cycle-reminders.js) - `kind`
// entscheidet, ob GET /pending nachher 'period_predicted' oder
// 'partner_period' ausliefert (Befund 2).
function insertCycleAnchor(ownerId, kind, anchorDate = '2026-06-29') {
  return db.prepare(
    `INSERT INTO cycle_reminder_anchors (user_id, anchor_date, kind) VALUES (?, ?, ?)`,
  ).run(ownerId, anchorDate, kind).lastInsertRowid;
}

const PAST = '2000-01-01T00:00:00';   // immer <= jetzt  -> faellig
const FUTURE = '2099-12-31T23:59:59';  // immer >  jetzt  -> nicht faellig

let currentUid = freshUser('admin');
const app = express();
app.use(express.json());
// Token-Scopes und Mitgliedsrechte pro Aufruf setzbar: der Router ist eine
// MISCHSTELLE (sein Pfad loest auf `calendar` auf, seine Zeilen stammen aus
// sechs Modulen) und muss die Rechte deshalb selbst stellen.
let currentScopes = null;          // null = ungescopte Session
let currentModuleAccess = null;    // null = Admin / unbeschraenkt
app.use((req, _res, next) => {
  req.authUserId = currentUid;
  req.session = { userId: currentUid, role: 'admin' };
  req.authScopes = currentScopes;
  req.sessionModuleAccess = currentModuleAccess;
  next();
});
app.use('/api/v1/reminders', remindersRouter);
app.use('/api/v1/tasks', tasksRouter);
app.use('/api/v1/calendar', calendarRouter);
// The central error handler of the app: validateRequest() hands its 400 on to it (#2810).
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/api/v1/reminders`;

test.after(() => server.close());

async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    // fetch verbietet einen Body bei GET/HEAD
    body: body != null && method !== 'GET' ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const at = (h, m) => `2026-05-01T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;

// --------------------------------------------------------
// GET /pending - entity_title-Join, Fälligkeit, Filter, Isolation
// --------------------------------------------------------
test('GET /pending liefert fällige Erinnerungen mit entity_title über alle vier Typen', async () => {
  const owner = freshUser();
  currentUid = owner;

  // Inventory is disabled by default in a fully migrated database. This test
  // deliberately exercises all four title joins, so enable every module only
  // for this request and restore the household setting afterwards.
  const disabledModulesBefore = readDisabledModulesConfig();
  writeDisabledModulesConfig('[]');

  try {
    const taskId = makeTask(owner, 'Steuererklärung');
    const eventId = makeEvent(owner, 'Zahnarzttermin');
    const subId = makeSubscription(owner, 'Spotify');
    const itemId = makeInventoryItem(owner, 'Kühlschrank');
    insertReminder(owner, 'task', taskId, PAST);
    insertReminder(owner, 'event', eventId, PAST);
    insertReminder(owner, 'subscription', subId, PAST);
    insertReminder(owner, 'inventory_item', itemId, PAST);

    const res = await call('GET', '/pending');
    assert.equal(res.status, 200);
    // Nur die vier fälligen dieses Nutzers (Isolation via created_by).
    assert.equal(res.body.data.length, 4);
    const byType = Object.fromEntries(res.body.data.map((r) => [r.entity_type, r.entity_title]));
    assert.equal(byType.task, 'Steuererklärung');
    assert.equal(byType.event, 'Zahnarzttermin');
    assert.equal(byType.subscription, 'Spotify');
    assert.equal(byType.inventory_item, 'Kühlschrank');
  } finally {
    writeDisabledModulesConfig(disabledModulesBefore);
  }
});

test('GET /pending schließt zukünftige und verworfene Erinnerungen aus', async () => {
  const owner = freshUser();
  currentUid = owner;

  const t = makeTask(owner);
  insertReminder(owner, 'task', t, PAST);              // faellig
  insertReminder(owner, 'task', makeTask(owner), FUTURE); // zukuenftig -> raus
  insertReminder(owner, 'task', makeTask(owner), PAST, 1); // dismissed -> raus

  const res = await call('GET', '/pending');
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 1);
  assert.equal(res.body.data[0].entity_id, t);
});

test('GET /pending ist sortiert nach remind_at aufsteigend', async () => {
  const owner = freshUser();
  currentUid = owner;
  insertReminder(owner, 'task', makeTask(owner), '2001-01-01T00:00:00');
  insertReminder(owner, 'task', makeTask(owner), '2000-01-01T00:00:00');
  insertReminder(owner, 'task', makeTask(owner), '2002-01-01T00:00:00');

  const res = await call('GET', '/pending');
  const times = res.body.data.map((r) => r.remind_at);
  assert.deepEqual(times, ['2000-01-01T00:00:00', '2001-01-01T00:00:00', '2002-01-01T00:00:00']);
});

test('GET /pending ist je Nutzer isoliert (kein Fremdzugriff)', async () => {
  const anna = freshUser();
  const bob = freshUser();
  insertReminder(anna, 'task', makeTask(anna), PAST);

  currentUid = bob;
  const res = await call('GET', '/pending');
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 0, 'Bob sieht Annas fällige Erinnerungen nicht');
});

test('GET /pending leaves fasting copy to the device locale', async () => {
  const owner = freshUser();
  currentUid = owner;
  const fastId = db.prepare(`INSERT INTO health_fasts (user_id, start_at, end_at, start_tzid, goal_minutes)
    VALUES (?, '2026-01-01T00:00:00.000Z', NULL, 'UTC', 60)`).run(owner).lastInsertRowid;
  insertReminder(owner, 'fasting_goal', fastId, PAST);
  insertReminder(owner, 'fasting_next_start', fastId, PAST);
  const response = await call('GET', '/pending');
  const fasting = response.body.data.filter((row) => row.entity_type.startsWith('fasting_'));
  assert.deepEqual(fasting.map((row) => row.entity_type), ['fasting_goal', 'fasting_next_start']);
  for (const row of fasting) {
    assert.equal('notification_title' in row, false);
    assert.equal('notification_body' in row, false);
    assert.equal('target_url' in row, false);
  }
});

test('GET /pending hides stale fasting rows while Health is disabled household-wide', async () => {
  const owner = freshUser();
  currentUid = owner;
  const fastId = db.prepare(`INSERT INTO health_fasts (user_id, start_at, end_at, start_tzid, goal_minutes)
    VALUES (?, '2026-01-01T00:00:00.000Z', NULL, 'UTC', 60)`).run(owner).lastInsertRowid;
  insertReminder(owner, 'fasting_goal', fastId, PAST);
  const disabledModulesBefore = readDisabledModulesConfig();
  writeDisabledModulesConfig('["health"]');
  try {
    const response = await call('GET', '/pending');
    assert.equal(response.status, 200);
    assert.equal(response.body.data.some((row) => row.entity_type === 'fasting_goal'), false);
  } finally {
    writeDisabledModulesConfig(disabledModulesBefore);
  }
});

test('GET /pending materialisiert Geburtstags-Artefakte (Seiteneffekt)', async () => {
  const owner = freshUser();
  currentUid = owner;
  const bId = db.prepare(
    `INSERT INTO birthdays (name, birth_date, created_by) VALUES ('Opa', '1950-03-14', ?)`,
  ).run(owner).lastInsertRowid;

  // Vor dem Aufruf: noch kein Kalender-Event verknüpft.
  assert.equal(db.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(bId).calendar_event_id, null);

  const res = await call('GET', '/pending');
  assert.equal(res.status, 200);

  // syncAllBirthdayReminders hat ein calendar_event materialisiert und verknüpft.
  const linked = db.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(bId).calendar_event_id;
  assert.ok(linked, 'Geburtstag hat nach GET /pending ein verknüpftes Kalender-Event');
});

// --------------------------------------------------------------------------
// GET /pending - cycle_anchor_kind / cycle_owner_name (Partner-Erinnerung)
//
// Ohne diese Felder sagt der In-App-Toast der Partnerperson "Nächste Periode -
// <Datum>", als wäre es die eigene - der Push-Weg (notifications.js) trägt
// `cycle_anchor_kind` schon lange, GET /pending bislang nicht.
// --------------------------------------------------------------------------
test('GET /pending traegt cycle_anchor_kind + cycle_owner_name an einer Partner-Erinnerung', async () => {
  const owner = freshUser('member');
  const partner = freshUser('member');

  const anchorId = insertCycleAnchor(owner, 'partner_period', '2026-06-29');
  insertReminder(partner, 'cycle_period', anchorId, PAST);

  currentUid = partner;
  const res = await call('GET', '/pending');
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 1);
  const row = res.body.data[0];
  assert.equal(row.cycle_anchor_kind, 'partner_period');
  const ownerName = db.prepare('SELECT display_name FROM users WHERE id = ?').get(owner).display_name;
  assert.equal(row.cycle_owner_name, ownerName, 'der Name gehoert dem Anker-Eigentuemer, nicht der Empfaengerin');
});

test('GET /pending traegt cycle_anchor_kind ohne cycle_owner_name an einer eigenen Perioden-Erinnerung', async () => {
  const owner = freshUser('member');

  const anchorId = insertCycleAnchor(owner, 'period_predicted', '2026-06-29');
  insertReminder(owner, 'cycle_period', anchorId, PAST);

  currentUid = owner;
  const res = await call('GET', '/pending');
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 1);
  const row = res.body.data[0];
  assert.equal(row.cycle_anchor_kind, 'period_predicted');
  assert.ok(!('cycle_owner_name' in row), 'die eigene Erinnerung nennt keinen Namen - es ist ja die eigene');
});

// Luecke zwischen der Loeschung des Ankers (z. B. der Eigentuemer wird
// geloescht oder aendert die Einstellung) und dem naechsten periodischen
// Sync, der die verwaiste Zeile eigentlich aufraeumt: bis dahin darf
// GET /pending eine 'cycle_period'/'cycle_log_nudge'-Zeile ohne Anker nicht
// ausliefern - ohne cycle_anchor_kind faellt der Client auf die eigene
// "naechste Periode"-Darstellung zurueck, was bei einer Partner-Erinnerung
// eine Falschzuordnung waere (schlimmer als gar nichts zu zeigen).
test('GET /pending zeigt eine verwaiste cycle_period-Erinnerung nicht, solange ihr Anker fehlt', async () => {
  const owner = freshUser('member');
  const partner = freshUser('member');

  const anchorId = insertCycleAnchor(owner, 'partner_period', '2026-06-29');
  insertReminder(partner, 'cycle_period', anchorId, PAST);

  // Die Luecke simulieren: Anker direkt geloescht, ohne dass der Sync schon
  // gelaufen waere und auch die reminders-Zeile mit entfernt haette.
  db.prepare('DELETE FROM cycle_reminder_anchors WHERE id = ?').run(anchorId);

  currentUid = partner;
  const res = await call('GET', '/pending');
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 0, 'eine Erinnerung ohne Anker darf nicht auftauchen, egal welchen Inhalt sie noch traegt');
});

// --------------------------------------------------------
// GET / (single) - Validierung
// --------------------------------------------------------
test('GET / lehnt ungültigen entity_type ab (400)', async () => {
  const res = await call('GET', '/?entity_type=bogus&entity_id=1');
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 400);
});

test('GET / lehnt fehlende entity_id ab (400)', async () => {
  const res = await call('GET', '/?entity_type=task');
  assert.equal(res.status, 400);
});

test('GET / liefert null, wenn keine Erinnerung existiert', async () => {
  const owner = freshUser();
  currentUid = owner;
  const res = await call('GET', `/?entity_type=task&entity_id=${makeTask(owner)}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.data, null);
});

// --------------------------------------------------------
// POST / - Validierungspfade
// --------------------------------------------------------
test('POST / lehnt ungültigen entity_type ab (400)', async () => {
  const owner = freshUser();
  currentUid = owner;
  const res = await call('POST', '', { entity_type: 'bogus', entity_id: makeTask(owner), remind_at: at(9, 0) });
  assert.equal(res.status, 400);
  // Since #2810 the schema of the operation refuses an origin outside the 16
  // known ones, naming the field; the derived ones still reach the route and
  // its own sentence (test:validate-small-modules-a).
  assert.deepEqual(res.body.fields, [{ path: 'body/entity_type', rule: 'enum' }]);
  // `pantry_item`/`document_expiry` stehen bewusst NICHT im Text: derselbe
  // Endpunkt weist beide im naechsten Zweig ab (der eine, weil ein Lauf ihn
  // minuetlich wieder herstellt; der andere, weil documents.js#syncDocument-
  // ExpiryReminder bei jedem Speichern ALLE Zeilen der Entitaet loescht). Die
  // drei uebrigen abgeleiteten Herkuenfte bleiben setzbar - dort haelt ein
  // handgesetzter Termin bis zur naechsten Aenderung ihres Objekts.
  assert.doesNotMatch(res.body.error, /pantry_item/);
  assert.doesNotMatch(res.body.error, /document_expiry/);
});

test('POST / lehnt fehlenden entity_type ab (400)', async () => {
  const owner = freshUser();
  currentUid = owner;
  const res = await call('POST', '', { entity_id: makeTask(owner), remind_at: at(9, 0) });
  assert.equal(res.status, 400);
});

test('POST / lehnt ungültige entity_id ab (400)', async () => {
  const res = await call('POST', '', { entity_type: 'task', entity_id: 'x', remind_at: at(9, 0) });
  assert.equal(res.status, 400);
});

test('POST / lehnt ungültige remind_at ab (400)', async () => {
  const owner = freshUser();
  currentUid = owner;
  const res = await call('POST', '', { entity_type: 'task', entity_id: makeTask(owner), remind_at: 'kein-datum' });
  assert.equal(res.status, 400);
});

// --------------------------------------------------------
// PUT / - Validierung der Entity-Parameter (Ergänzung zu multi-reminders)
// --------------------------------------------------------
test('PUT / lehnt ungültige entity-Parameter ab (400)', async () => {
  const res = await call('PUT', '/?entity_type=bogus&entity_id=1', { remind_ats: [at(9, 0)] });
  assert.equal(res.status, 400);
});

// Ersetzen hiess vorher Loeschen und Neuanlegen: eine gelesene, vergangene
// Erinnerung kam nach jedem Speichern derselben Menge ungelesen und mit neuer
// ID zurueck und meldete sich in /pending erneut (PWA-Dialog einer Serie,
// /reminders/upcoming eines nativen Clients).
test('PUT / behält unveränderte Zeitpunkte samt ID, Gelesen- und Push-Status', async () => {
  const owner = freshUser();
  currentUid = owner;
  const taskId = makeTask(owner);
  const path = `/?entity_type=task&entity_id=${taskId}`;

  const first = await call('PUT', path, { remind_ats: [PAST, at(9, 0)] });
  assert.equal(first.status, 200);
  const kept = db.prepare(`SELECT id FROM reminders WHERE entity_type = 'task' AND entity_id = ? AND remind_at = ?`)
    .get(taskId, PAST).id;
  assert.equal((await call('PATCH', `/${kept}/dismiss`)).status, 200);
  db.prepare(`UPDATE reminders SET pushed_at = '2000-01-01 00:00:05' WHERE id = ?`).run(kept);

  const second = await call('PUT', path, { remind_ats: [PAST, at(10, 0)] });
  assert.equal(second.status, 200);

  const rows = db.prepare(`
    SELECT id, remind_at, dismissed, pushed_at FROM reminders
    WHERE entity_type = 'task' AND entity_id = ? ORDER BY remind_at
  `).all(taskId);
  assert.deepEqual(rows.map((r) => r.remind_at), [PAST, at(10, 0)]);
  assert.equal(rows[0].id, kept);
  assert.equal(rows[0].dismissed, 1);
  assert.equal(rows[0].pushed_at, '2000-01-01 00:00:05');
  assert.equal(rows[1].dismissed, 0);
  assert.deepEqual(second.body.data.map((r) => r.remind_at), [at(10, 0)]);

  const pending = await call('GET', '/pending');
  assert.ok(!pending.body.data.some((r) => r.id === kept), 'gelesene Erinnerung meldet sich nicht erneut');
});

// --------------------------------------------------------
// PATCH /:id/dismiss - Zustandsübergang + Isolation
// --------------------------------------------------------
test('PATCH /:id/dismiss lehnt ungültige ID ab (400)', async () => {
  const res = await call('PATCH', '/abc/dismiss');
  assert.equal(res.status, 400);
});

test('PATCH /:id/dismiss liefert 404 für nicht existierende Erinnerung', async () => {
  const res = await call('PATCH', '/999999/dismiss');
  assert.equal(res.status, 404);
});

test('PATCH /:id/dismiss verweigert fremde Erinnerung (404, kein Bypass)', async () => {
  const anna = freshUser();
  const rid = insertReminder(anna, 'task', makeTask(anna), PAST);

  currentUid = freshUser(); // fremder Nutzer (auch als admin-Session)
  const res = await call('PATCH', `/${rid}/dismiss`);
  assert.equal(res.status, 404);
  // DB unverändert: weiterhin nicht verworfen.
  assert.equal(db.prepare('SELECT dismissed FROM reminders WHERE id = ?').get(rid).dismissed, 0);
});

test('PATCH /:id/dismiss verwirft eigene Erinnerung und entfernt sie aus /pending', async () => {
  const owner = freshUser();
  currentUid = owner;
  const rid = insertReminder(owner, 'task', makeTask(owner), PAST);

  const res = await call('PATCH', `/${rid}/dismiss`);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.id, rid);
  assert.equal(db.prepare('SELECT dismissed FROM reminders WHERE id = ?').get(rid).dismissed, 1);

  const pending = await call('GET', '/pending');
  assert.equal(pending.body.data.length, 0, 'verworfene Erinnerung erscheint nicht mehr in /pending');
});

test('PATCH /:id/dismiss laesst eine faellige Vorsorge auf der Uebersicht (#4226)', async () => {
  const owner = freshUser();
  currentUid = owner;
  const typeId = db.prepare(`
    INSERT INTO health_prevention_types (name, kind, default_interval_months, icon)
    VALUES ('Tetanus', 'vaccination', 120, 'syringe')
  `).run().lastInsertRowid;
  const recordId = db.prepare(`
    INSERT INTO health_prevention_records (user_id, type_id, given_on, next_due_on, visibility, created_by)
    VALUES (?, ?, '2020-01-01', '2020-06-01', 'private', ?)
  `).run(owner, typeId, owner).lastInsertRowid;
  const rid = insertReminder(owner, 'health_prevention_due', recordId, PAST);

  const res = await call('PATCH', `/${rid}/dismiss`);
  assert.equal(res.status, 200);
  assert.equal(db.prepare('SELECT dismissed FROM reminders WHERE id = ?').get(rid).dismissed, 1);

  const pending = await call('GET', '/pending');
  const row = pending.body.data.find((/** @type {{ id: number, dismissed: number, entity_title: string }} */ item) => item.id === rid);
  assert.ok(row, 'die verworfene Vorsorge bleibt in /pending');
  assert.equal(row.dismissed, 1);
  assert.equal(row.entity_title, 'Tetanus');
});

// --------------------------------------------------------
// DELETE /:id - Löschung + Isolation
// --------------------------------------------------------
test('DELETE /:id lehnt ungültige ID ab (400)', async () => {
  const res = await call('DELETE', '/abc');
  assert.equal(res.status, 400);
});

test('DELETE /:id liefert 404 für nicht existierende Erinnerung', async () => {
  const res = await call('DELETE', '/999999');
  assert.equal(res.status, 404);
});

test('DELETE /:id verweigert fremde Erinnerung (404, kein Bypass)', async () => {
  const anna = freshUser();
  const rid = insertReminder(anna, 'task', makeTask(anna), PAST);

  currentUid = freshUser();
  const res = await call('DELETE', `/${rid}`);
  assert.equal(res.status, 404);
  assert.ok(db.prepare('SELECT id FROM reminders WHERE id = ?').get(rid), 'fremde Erinnerung bleibt bestehen');
});

test('DELETE /:id löscht eigene Erinnerung dauerhaft (204)', async () => {
  const owner = freshUser();
  currentUid = owner;
  const rid = insertReminder(owner, 'task', makeTask(owner), PAST);

  const res = await call('DELETE', `/${rid}`);
  assert.equal(res.status, 204);
  assert.equal(res.body, null);
  assert.equal(db.prepare('SELECT id FROM reminders WHERE id = ?').get(rid), undefined);
});

// --------------------------------------------------------
// DELETE /?entity - Massenlöschung je Entität + Isolation
// --------------------------------------------------------
test('DELETE /?entity lehnt ungültige entity-Parameter ab (400)', async () => {
  const res = await call('DELETE', '/?entity_type=task');
  assert.equal(res.status, 400);
});

test('DELETE /?entity löscht alle eigenen Erinnerungen der Entität, fremde bleiben', async () => {
  const anna = freshUser();
  const bob = freshUser();
  const eventId = makeEvent(anna);
  // Anna: zwei Erinnerungen am selben Event; Bob: eine am selben Event.
  insertReminder(anna, 'event', eventId, at(8, 0));
  insertReminder(anna, 'event', eventId, at(9, 0));
  const bobRid = insertReminder(bob, 'event', eventId, at(7, 0));

  currentUid = anna;
  const res = await call('DELETE', `/?entity_type=event&entity_id=${eventId}`);
  assert.equal(res.status, 204);

  const annaLeft = db.prepare(
    'SELECT COUNT(*) c FROM reminders WHERE entity_type = ? AND entity_id = ? AND created_by = ?',
  ).get('event', eventId, anna).c;
  assert.equal(annaLeft, 0, 'Annas Erinnerungen sind weg');
  assert.ok(db.prepare('SELECT id FROM reminders WHERE id = ?').get(bobRid), 'Bobs Erinnerung bleibt unberührt');
});

// --------------------------------------------------------------------------
// DER PFAD SAGT `calendar`, DIE ZEILEN KOMMEN AUS SECHS MODULEN
//
// Befund aus der PR-Review zu #811, aelter als das Feature: `moduleForPath()`
// bildet den ganzen Reminders-Router auf `calendar` ab (scopes.js), der
// Pfad-Guard in server/index.js fragt also nur danach. Ausgeliefert werden aber
// Aufgabentitel, Abo-Namen, Inventar-Gegenstaende und Vorratsartikel.
// --------------------------------------------------------------------------
test('ein calendar-Token liest ueber /pending keine fremden Modultitel', async () => {
  const owner = freshUser();
  currentUid = owner;
  insertReminder(owner, 'subscription', makeSubscription(owner, 'Spotify'), PAST);
  insertReminder(owner, 'inventory_item', makeInventoryItem(owner, 'Herd'), PAST);
  insertReminder(owner, 'event', makeEvent(owner, 'Elternabend'), PAST);

  currentScopes = ['calendar:read'];
  try {
    const res = await call('GET', '/pending');
    assert.equal(res.status, 200);
    const types = res.body.data.map((r) => r.entity_type);
    assert.deepEqual([...new Set(types)], ['event'],
      'ein calendar-Token bekam Abo- und Inventarnamen, ohne je diese Scopes zu besitzen');
  } finally {
    currentScopes = null;
  }
});

test('ein calendar-Token verwirft keine fremde Modul-Erinnerung', async () => {
  const owner = freshUser();
  currentUid = owner;
  const id = insertReminder(owner, 'subscription', makeSubscription(owner, 'Disney'), PAST);

  currentScopes = ['calendar:write'];
  try {
    const res = await call('PATCH', `/${id}/dismiss`);
    assert.equal(res.status, 403);
    assert.equal(db.prepare('SELECT dismissed FROM reminders WHERE id = ?').get(id).dismissed, 0);
  } finally {
    currentScopes = null;
  }
});

test('ein entzogenes Modul verschwindet auch aus /pending', async () => {
  const owner = freshUser();
  currentUid = owner;
  insertReminder(owner, 'pantry_item', 1, PAST);
  insertReminder(owner, 'waste_pickup', 1, PAST);
  insertReminder(owner, 'task', makeTask(owner, 'Kehrwoche'), PAST);

  // access_permissions-Achse: dieselbe Frage, andere Herkunft der Antwort.
  currentModuleAccess = { pantry: 'none', waste: 'none' };
  try {
    const res = await call('GET', '/pending');
    assert.equal(res.status, 200);
    assert.ok(!res.body.data.some((r) => r.entity_type === 'pantry_item'),
      'der Pfad-Guard fragt nach `calendar` und laesst pantry durch - die Route muss selbst filtern');
    assert.ok(!res.body.data.some((r) => r.entity_type === 'waste_pickup'),
      'dieselbe Filterung gilt fuer waste_pickup (#1063 Phase 8)');
    assert.ok(res.body.data.some((r) => r.entity_type === 'task'), 'und nichts anderes wegnehmen');
  } finally {
    currentModuleAccess = null;
  }
});

test('ein Token ohne jeden lesbaren Scope bekommt eine leere Liste, keinen Fehler', async () => {
  const owner = freshUser();
  currentUid = owner;
  insertReminder(owner, 'task', makeTask(owner, 'Allein'), PAST);

  currentScopes = ['weather:read'];
  try {
    const res = await call('GET', '/pending');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data, [], 'ein leeres IN () waere ein SQL-Fehler statt einer Antwort');
  } finally {
    currentScopes = null;
  }
});

test('GET /?entity_type= antwortet 403 statt den Titel zu verraten', async () => {
  const owner = freshUser();
  currentUid = owner;
  const sub = makeSubscription(owner, 'Netflix Family');
  insertReminder(owner, 'subscription', sub, FUTURE);

  currentScopes = ['calendar:read'];
  try {
    const res = await call('GET', `/?entity_type=subscription&entity_id=${sub}`);
    assert.equal(res.status, 403);
  } finally {
    currentScopes = null;
  }
});

// --------------------------------------------------------
// DIE GLOCKE IN DEN LISTEN: `has_reminder` an GET /tasks und GET /calendar
// liest dieselben Zeilen wie GET / und GET /all - eigene Zeile, nicht
// verworfen, je Betrachter - und heisst "das meldet sich bei dir" (#2687):
// an einer Serie nur das Vorkommen, zu dem die Erinnerung gehoert, an einer
// erledigten oder abgelegten Aufgabe nichts.
// --------------------------------------------------------

/**
 * @param {string} path  Pfad unter /api/v1, etwa `/tasks`
 * @param {number | bigint} uid
 * @returns {Promise<any[]>}
 */
async function listAs(path, uid) {
  const before = currentUid;
  currentUid = uid;
  try {
    const res = await fetch(`http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/api/v1${path}`);
    assert.equal(res.status, 200, `${path}: ${res.status}`);
    return (await res.json()).data;
  } finally {
    currentUid = before;
  }
}

/**
 * @param {number | bigint} owner
 * @param {Record<string, string | number | null>} fields
 * @returns {number}
 */
function makeEventWith(owner, fields) {
  const f = {
    title: 'Termin', start_datetime: '2035-04-02T14:00', end_datetime: '2035-04-02T15:00',
    recurrence_rule: null, recurrence_parent_id: null, recurrence_id: null, overridden_fields: null,
    ...fields, created_by: owner,
  };
  return Number(db.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, created_by, visibility, external_source,
       recurrence_rule, recurrence_parent_id, recurrence_id, overridden_fields)
    VALUES (@title, @start_datetime, @end_datetime, @created_by, 'all', 'local',
       @recurrence_rule, @recurrence_parent_id, @recurrence_id, @overridden_fields)
  `).run(f).lastInsertRowid);
}

test('GET /tasks: has_reminder je Betrachter - eigene, nicht verworfene Erinnerung', async () => {
  const anna = freshUser();
  const ben = freshUser();
  const mine = Number(makeTask(anna, 'Muell rausbringen'));
  const bens = Number(makeTask(anna, 'Rasen maehen'));
  const gone = Number(makeTask(anna, 'Verworfen'));
  const quiet = Number(makeTask(anna, 'Ohne Glocke'));
  insertReminder(anna, 'task', mine, FUTURE);
  insertReminder(ben, 'task', bens, FUTURE);
  insertReminder(anna, 'task', gone, PAST, 1);
  // Dieselbe Zahl als Termin ist keine Erinnerung an die Aufgabe.
  insertReminder(anna, 'event', quiet, FUTURE);

  const forAnna = new Map((await listAs('/tasks', anna)).map((t) => [t.id, t.has_reminder]));
  assert.equal(forAnna.get(mine), true);
  assert.equal(forAnna.get(bens), false, 'Bens Erinnerung meldet sich bei Ben, nicht bei Anna');
  assert.equal(forAnna.get(gone), false, 'verworfen zaehlt nicht - GET / liefert sie auch nicht');
  assert.equal(forAnna.get(quiet), false);
  const forBen = new Map((await listAs('/tasks', ben)).map((t) => [t.id, t.has_reminder]));
  assert.equal(forBen.get(mine), false);
  assert.equal(forBen.get(bens), true);
  db.prepare("DELETE FROM reminders WHERE entity_type = 'event' AND entity_id = ?").run(quiet);
});

test('GET /tasks: erledigt oder abgelegt heisst keine Glocke - Wiederoeffnen bringt sie zurueck (#2687)', async () => {
  const anna = freshUser();
  const task = Number(makeTask(anna, 'Altglas'));
  insertReminder(anna, 'task', task, FUTURE);
  /** @returns {Promise<boolean | undefined>} */
  const bell = async () => (await listAs('/tasks?archived=1', anna)).find((t) => t.id === task)?.has_reminder;
  assert.equal(await bell(), true, 'Vorbedingung: offen mit Erinnerung');

  db.prepare("UPDATE tasks SET status = 'done' WHERE id = ?").run(task);
  assert.equal(await bell(), false, 'erledigt: soll nicht mehr erinnern');
  db.prepare("UPDATE tasks SET status = 'open', archived_at = '2035-03-01T10:00:00Z' WHERE id = ?").run(task);
  assert.equal(await bell(), false, 'abgelegt: ebenso');
  db.prepare('UPDATE tasks SET archived_at = NULL WHERE id = ?').run(task);
  assert.equal(await bell(), true, 'die Zeile stand die ganze Zeit - wieder offen meldet sie sich wieder');
});

test('GET /calendar: has_reminder je Betrachter, auch in der Suche', async () => {
  const anna = freshUser();
  const ben = freshUser();
  const dentist = makeEventWith(anna, { title: 'Zahnarzt Glocke' });
  const football = makeEventWith(anna, { title: 'Fussball Glocke', start_datetime: '2035-04-02T17:00', end_datetime: '2035-04-02T18:00' });
  insertReminder(anna, 'event', dentist, FUTURE);
  insertReminder(anna, 'event', football, PAST, 1);

  const forAnna = new Map((await listAs('/calendar?from=2035-04-01&to=2035-04-03', anna)).map((e) => [e.id, e.has_reminder]));
  assert.equal(forAnna.get(dentist), true);
  assert.equal(forAnna.get(football), false, 'verworfen zaehlt nicht');
  const forBen = new Map((await listAs('/calendar?from=2035-04-01&to=2035-04-03', ben)).map((e) => [e.id, e.has_reminder]));
  assert.equal(forBen.get(dentist), false);
  const search = await listAs('/calendar/search?q=Zahnarzt', anna);
  assert.equal(search.find((e) => e.id === dentist)?.has_reminder, true, 'die Suche zeichnet dieselben Agenda-Zeilen');
});

/**
 * Die Vorkommen einer Serie im Mai 2035, als `Beginn -> has_reminder`.
 * @param {number} series
 * @param {number | bigint} uid
 * @returns {Promise<Record<string, boolean>>}
 */
async function bellsOfSeries(series, uid) {
  const rows = (await listAs('/calendar?from=2035-05-01&to=2035-05-31', uid)).filter((e) => e.series_id === series);
  return Object.fromEntries(rows.map((e) => [String(e.start_datetime).slice(0, 10), e.has_reminder]));
}

test('GET /calendar: die Erinnerung einer Serie steht an EINEM Vorkommen - dem ersten, das bei oder nach ihr beginnt (#2687)', async () => {
  const anna = freshUser();
  const series = makeEventWith(anna, {
    title: 'Klavier Glocke', start_datetime: '2035-05-07T16:00', end_datetime: '2035-05-07T17:00',
    recurrence_rule: 'FREQ=WEEKLY;COUNT=4',
  });
  assert.deepEqual(await bellsOfSeries(series, anna), {
    '2035-05-07': false, '2035-05-14': false, '2035-05-21': false, '2035-05-28': false,
  }, 'Vorbedingung: vier Vorkommen, keine Erinnerung');

  // Einen Tag vor dem Beginn der Serie: sie rechnet von dort (#2468), meldet
  // sich einmal und gehoert zum ersten Vorkommen. Die anderen bleiben still.
  const first = insertReminder(anna, 'event', series, '2035-05-06T12:00:00');
  assert.deepEqual(await bellsOfSeries(series, anna), {
    '2035-05-07': true, '2035-05-14': false, '2035-05-21': false, '2035-05-28': false,
  });
  // Die Stammzeile nennt ihr erstes Vorkommen und traegt dessen Antwort.
  const master = await listAs(`/calendar/${series}`, anna);
  assert.equal(/** @type {any} */ (master).has_reminder, true);

  // Eine zweite Zeile nach dem Beginn des ersten Vorkommens - so entsteht sie,
  // wenn eine fremde Serie vom geoeffneten Vorkommen rechnet: sie gehoert zum
  // dritten, vor dem sie liegt.
  insertReminder(anna, 'event', series, '2035-05-20T12:00:00');
  assert.deepEqual(await bellsOfSeries(series, anna), {
    '2035-05-07': true, '2035-05-14': false, '2035-05-21': true, '2035-05-28': false,
  });

  // Verworfen ist verworfen: die erste Zeile zaehlt nicht mehr.
  db.prepare('UPDATE reminders SET dismissed = 1 WHERE id = ?').run(first);
  assert.deepEqual(await bellsOfSeries(series, anna), {
    '2035-05-07': false, '2035-05-14': false, '2035-05-21': true, '2035-05-28': false,
  });
});

test('GET /calendar: verschoben traegt das Vorkommen die Glocke weiter, geloescht steht sie nirgends', async () => {
  const anna = freshUser();
  const series = makeEventWith(anna, {
    title: 'Chor Glocke', start_datetime: '2035-05-07T16:00', end_datetime: '2035-05-07T17:00',
    recurrence_rule: 'FREQ=WEEKLY;COUNT=4',
  });
  insertReminder(anna, 'event', series, '2035-05-06T12:00:00');

  // Das erste Vorkommen auf den Folgetag verschoben: Ausnahme plus verknuepftes
  // Einzelvorkommen an seinem Platz. Es findet statt und erbt die Erinnerung.
  db.prepare('INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)').run(series, '2035-05-07');
  const moved = makeEventWith(anna, {
    title: 'Chor Glocke', start_datetime: '2035-05-08T16:00', end_datetime: '2035-05-08T17:00',
    recurrence_parent_id: series, recurrence_id: '2035-05-07',
    overridden_fields: '["start_datetime","end_datetime"]',
  });
  assert.deepEqual(await bellsOfSeries(series, anna), {
    '2035-05-08': true, '2035-05-14': false, '2035-05-21': false, '2035-05-28': false,
  });

  // Geloescht: nur die Ausnahme bleibt. Die Zustellung ueberspringt die Zeile
  // (#2470), und kein Vorkommen verspricht sie.
  db.prepare('DELETE FROM calendar_events WHERE id = ?').run(moved);
  assert.deepEqual(await bellsOfSeries(series, anna), {
    '2035-05-14': false, '2035-05-21': false, '2035-05-28': false,
  });
});

test('GET /calendar: ein Vorkommen mit eigenen Erinnerungen fragt bei sich', async () => {
  const anna = freshUser();
  const series = makeEventWith(anna, {
    title: 'Turnen Glocke', start_datetime: '2035-05-07T16:00', end_datetime: '2035-05-07T17:00',
    recurrence_rule: 'FREQ=WEEKLY;COUNT=4',
  });
  insertReminder(anna, 'event', series, '2035-05-06T12:00:00');
  // Das dritte Vorkommen ist verschoben und fuehrt eigene Erinnerungen - und
  // hat keine. Die Leseansicht fragt dort, die Glocke auch.
  db.prepare('INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)').run(series, '2035-05-21');
  const moved = makeEventWith(anna, {
    title: 'Turnen Glocke', start_datetime: '2035-05-22T16:00', end_datetime: '2035-05-22T17:00',
    recurrence_parent_id: series, recurrence_id: '2035-05-21',
    overridden_fields: '["start_datetime","end_datetime","reminders"]',
  });

  assert.deepEqual(await bellsOfSeries(series, anna), {
    '2035-05-07': true, '2035-05-14': false, '2035-05-22': false, '2035-05-28': false,
  });
  // Seine eigene Zeile gehoert ihm, wann immer sie liegt.
  insertReminder(anna, 'event', moved, FUTURE);
  assert.deepEqual(await bellsOfSeries(series, anna), {
    '2035-05-07': true, '2035-05-14': false, '2035-05-22': true, '2035-05-28': false,
  });
});
