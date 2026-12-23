/**
 * Modul: Health-API-Test
 * Zweck: CRUD, user_id-Scoping und Visibility für Vitalwerte, Medikamente
 *        (+ Schedules/Logs), Laborbefunde (+ Analyten) und Aktivitäten.
 * Ausführen: node --test test/test-health-api.js
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createHealthApp } from './health-app.js';
import Database from 'better-sqlite3-multiple-ciphers';

process.env.DB_PATH = ':memory:';

const {
  MIGRATIONS,
  _setTestDatabase,
} = await import('../server/db.js');
const { default: idempotencyMiddleware } = await import('../server/middleware/idempotency.js');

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

const userA = db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('alice', 'Alice', '$2b$12$x', 'member')`).run().lastInsertRowid;
const userB = db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('bob', 'Bob', '$2b$12$x', 'member')`).run().lastInsertRowid;

let session = { userId: userA, role: 'member' };
// Grosszuegiger als der express.json()-Standard (100kb): sonst wuerde
// body-parser einen ueberlangen Cycle-Import-Body schon VOR der Route mit
// einem HTML-413 abweisen, statt der Route ihre eigene 100-KB-Grenze mit
// einem JSON-400 pruefen zu lassen - genau wie in server/index.js, wo
// BODY_LIMIT (server/utils/upload-limit.js) aus demselben Grund groesser ist
// als jede einzelne Feature-Obergrenze.
// Wie in server/index.js: die Idempotenz-Middleware vor den Routen. Ohne
// `Idempotency-Key` ist sie folgenlos (#822), mit ihm haelt sie #2069.
// createHealthApp (test/health-app.js): echter Praefix, defaultEmptyBody und
// der zentrale Fehlerhandler, wie validateRequest() sie braucht (#2810).
const app = await createHealthApp({
  jsonLimit: '10mb',
  auth: (req, _res, next) => {
    req.authUserId = session.userId;
    req.authRole = session.role;
    req.session = { userId: session.userId, role: session.role };
    next();
  },
  before: [['/api/v1', idempotencyMiddleware]],
});
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/api/v1/health`;

async function call(method, path, body, headers = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

function asA() { session = { userId: userA, role: 'member' }; }

/**
 * A whole cycle day log as POST /cycle/logs takes it since #2810: every field
 * the upsert replaces, the ones not named with the value leaving them out
 * stood for up to v2.93 (`null` = not given, `visibility: null` = private).
 * `feelings`/`mood` stay optional and are only sent when the case names them.
 * @param {Record<string, unknown>} fields
 */
const wholeDay = (fields) => ({
  flow: null, note: null, visibility: null, symptoms: null, basal_temp: null, basal_temp_unit: null,
  cervix_mucus: null, lh_test: null, pregnancy_test: null, intimacy: null, ...fields,
});

/**
 * Whole cycle settings as PUT /cycle/settings takes them since #2810, the
 * fields not named with the default leaving them out stood for up to v2.93.
 * @param {Record<string, unknown>} fields
 */
const wholeSettings = (fields) => ({
  cycle_length_avg: null, period_length_avg: null, luteal_length: null, track_fertility: true, pregnancy_mode: false,
  pregnancy_due_date: null, default_visibility: null, remind_period_days_before: null, remind_log_daily: false,
  contraception: null, perimenopause_mode: false, show_pms: true, notify_partner_user_id: null, notify_partner_days_before: null,
  ...fields,
});
function asB() { session = { userId: userB, role: 'member' }; }

// ========================================================
// Vitalwerte
// ========================================================

test('Vitals: POST erstellt Messung, default visibility=private', async () => {
  asA();
  const res = await call('POST', '/vitals', {
    type: 'bp', value_num: 120, value_num2: 80, value_num3: 60, unit: 'mmHg',
    measured_at: '2026-06-01T08:00',
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.type, 'bp');
  assert.equal(res.body.data.value_num, 120);
  assert.equal(res.body.data.value_num2, 80);
  assert.equal(res.body.data.visibility, 'private');
  assert.equal(res.body.data.user_id, userA);
});

test('Vitals: POST ohne measured_at → 400', async () => {
  asA();
  const res = await call('POST', '/vitals', { type: 'weight', value_num: 70 });
  assert.equal(res.status, 400);
});

test('Vitals: GET liefert eigene Messungen', async () => {
  asA();
  const res = await call('GET', '/vitals');
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 1);
});

test('Vitals: type-Filter greift', async () => {
  asA();
  await call('POST', '/vitals', { type: 'weight', value_num: 71, unit: 'kg', measured_at: '2026-06-02T08:00' });
  const bp = await call('GET', '/vitals?type=bp');
  assert.equal(bp.body.data.length, 1);
  const weight = await call('GET', '/vitals?type=weight');
  assert.equal(weight.body.data.length, 1);
});

test('Vitals: Scoping — Bob sieht Alices private Messungen nicht', async () => {
  asB();
  const res = await call('GET', '/vitals');
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 0);
});

test('Vitals: Visibility=family macht Messung für Bob sichtbar', async () => {
  asA();
  const created = await call('POST', '/vitals', {
    type: 'glucose', value_num: 95, unit: 'mg/dL', measured_at: '2026-06-03T08:00', visibility: 'family',
  });
  assert.equal(created.status, 201);
  asB();
  const res = await call('GET', '/vitals');
  assert.equal(res.body.data.length, 1);
  assert.equal(res.body.data[0].type, 'glucose');
});

test('Vitals: Personen-Filter user_id zeigt nur family-Zeilen fremder Person', async () => {
  asB();
  const res = await call('GET', `/vitals?user_id=${userA}`);
  // Nur die glucose-Messung (family), nicht bp/weight (private)
  assert.equal(res.body.data.length, 1);
  assert.equal(res.body.data[0].visibility, 'family');
});

test('Vitals: PATCH durch Nicht-Eigentümer → 404', async () => {
  asA();
  const glucose = (await call('GET', '/vitals?type=glucose')).body.data[0];
  asB();
  const res = await call('PATCH', `/vitals/${glucose.id}`, { value_num: 200 });
  assert.equal(res.status, 404);
});

test('Vitals: PATCH durch Eigentümer aktualisiert', async () => {
  asA();
  const glucose = (await call('GET', '/vitals?type=glucose')).body.data[0];
  const res = await call('PATCH', `/vitals/${glucose.id}`, { value_num: 99, visibility: 'private' });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.value_num, 99);
  assert.equal(res.body.data.visibility, 'private');
});

test('Vitals: DELETE durch Eigentümer, danach 404', async () => {
  asA();
  const weight = (await call('GET', '/vitals?type=weight')).body.data[0];
  const del = await call('DELETE', `/vitals/${weight.id}`);
  assert.equal(del.status, 204);
  const patch = await call('PATCH', `/vitals/${weight.id}`, { value_num: 1 });
  assert.equal(patch.status, 404);
});

// Critique R19: was kein Mensch messen kann, speichert der Server nicht.
// Die Grenzen sind grosszuegig (server/routes/health/vital-limits.js) - ein
// ungewoehnlicher, aber moeglicher Wert geht durch.
test('Vitals: unmoegliche Werte -> 400 mit Grund, moegliche Extremwerte gehen durch', async () => {
  asA();
  const at = '2026-06-05T08:00';
  for (const [body, reason] of [
    [{ type: 'bp', value_num: 80, value_num2: 120, unit: 'mmHg' }, 'health_vital_bp_order'],
    [{ type: 'bp', value_num: 120, value_num2: 120, unit: 'mmHg' }, 'health_vital_bp_order'],
    [{ type: 'bp', value_num: 400, value_num2: 80, unit: 'mmHg' }, 'health_vital_out_of_range'],
    [{ type: 'bp', value_num: 120, value_num2: 80, value_num3: 400, unit: 'mmHg' }, 'health_vital_out_of_range'],
    [{ type: 'weight', value_num: 6500, unit: 'kg' }, 'health_vital_out_of_range'],
    [{ type: 'weight', value_num: 0, unit: 'kg' }, 'health_vital_out_of_range'],
    [{ type: 'spo2', value_num: 101, unit: '%' }, 'health_vital_out_of_range'],
    [{ type: 'spo2', value_num: 101 }, 'health_vital_out_of_range'],
    // Review #2049: ohne oder mit fremder Einheit galt nur der obere Rand.
    [{ type: 'spo2', value_num: -10 }, 'health_vital_out_of_range'],
    [{ type: 'temp', value_num: 60, unit: '°C' }, 'health_vital_out_of_range'],
    [{ type: 'glucose', value_num: 5000, unit: 'mg/dL' }, 'health_vital_out_of_range'],
    [{ type: 'glucose', value_num: 150, unit: 'mmol/L' }, 'health_vital_out_of_range'],
  ]) {
    const res = await call('POST', '/vitals', { ...body, measured_at: at });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.reason, reason, JSON.stringify(body));
  }
  for (const body of [
    { type: 'weight', value_num: 650, unit: 'kg' },
    { type: 'weight', value_num: 0.6, unit: 'kg' },
    { type: 'temp', value_num: 104, unit: '°F' },
    { type: 'glucose', value_num: 600, unit: 'mg/dL' },
    { type: 'spo2', value_num: 100, unit: '%' },
    { type: 'bp', value_num: 220, value_num2: 130, value_num3: 180, unit: 'mmHg' },
  ]) {
    const res = await call('POST', '/vitals', { ...body, measured_at: at });
    assert.equal(res.status, 201, JSON.stringify(body));
  }
});

// #2375: `unit` war freier Text. "g" entging den harten Grenzen, eine Einheit
// ohne Umrechnung stand unumgerechnet neben kg. Angenommen wird, was die Metrik
// listet oder die Umrechnung kennt; geprueft wird der umgerechnete Wert.
test('#2375: POST lehnt eine Einheit ab, die niemand umrechnen kann', async () => {
  asA();
  const at = '2026-06-05T08:00';
  const before = db.prepare('SELECT COUNT(*) AS n FROM health_vitals').get().n;
  for (const body of [
    { type: 'weight', value_num: 90, unit: 'furlong' },
    { type: 'weight', value_num: 80, unit: 'kgs' },
    { type: 'height', value_num: 70, unit: 'ft' },
    { type: 'temp', value_num: 300, unit: 'K' },
    { type: 'glucose', value_num: 90, unit: 'g/L' },
    { type: 'spo2', value_num: 97, unit: 'percent' },
    { type: 'sleep', value_num: 420, unit: 'min' },
    { type: 'bp', value_num: 16, value_num2: 10, unit: 'kPa' },
    // Die Einheit einer anderen Messart ist hier keine.
    { type: 'height', value_num: 80, unit: 'kg' },
    { type: 'weight', value_num: 80, unit: 'cm' },
    // Die Stimmung ist eine Stufe und fuehrt gar keine Einheit.
    { type: 'mood', value_num: 3, unit: 'kg' },
    // Review #2049: ein Einheitsname wie eine Objekt-Eigenschaft warf vorher 500.
    { type: 'weight', value_num: 70, unit: 'constructor' },
    { type: 'bp', value_num: 120, value_num2: 80, unit: 'toString' },
    { type: 'weight', value_num: 70, unit: '__proto__' },
  ]) {
    const res = await call('POST', '/vitals', { ...body, measured_at: at });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.reason, 'health_vital_unit_invalid', JSON.stringify(body));
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM health_vitals').get().n, before, 'nichts geschrieben');
  const named = await call('POST', '/vitals', { type: 'weight', value_num: 90, unit: 'furlong', measured_at: at });
  assert.match(named.body.error, /kg, lb, g, lbs, stone/, 'API-Nutzer erfahren, was geht');
});

test('#2375: was die Metrik listet oder die Umrechnung kennt, geht durch und bleibt, wie es kam', async () => {
  asA();
  const at = '2026-06-05T08:00';
  for (const body of [
    { type: 'weight', value_num: 80, unit: 'kg' }, { type: 'weight', value_num: 180, unit: 'lb' },
    { type: 'weight', value_num: 95400, unit: 'g' }, { type: 'weight', value_num: 180, unit: 'lbs' },
    { type: 'weight', value_num: 15, unit: 'stone' }, { type: 'weight', value_num: 80, unit: 'KG' },
    { type: 'height', value_num: 180, unit: 'cm' }, { type: 'height', value_num: 70, unit: 'in' },
    { type: 'height', value_num: 1.8, unit: 'm' }, { type: 'head_circumference', value_num: 400, unit: 'mm' },
    { type: 'head_circumference', value_num: 40, unit: 'cm' }, { type: 'head_circumference', value_num: 16, unit: 'in' },
    { type: 'glucose', value_num: 90, unit: 'mg/dL' }, { type: 'glucose', value_num: 5, unit: 'mmol/L' },
    { type: 'glucose', value_num: 90, unit: 'mg/dl' },
    { type: 'temp', value_num: 37, unit: '°C' }, { type: 'temp', value_num: 98, unit: '°F' },
    { type: 'temp', value_num: 37, unit: 'C' }, { type: 'temp', value_num: 98, unit: 'f' },
    { type: 'spo2', value_num: 97, unit: '%' }, { type: 'sleep', value_num: 7.5, unit: 'h' },
    { type: 'bp', value_num: 120, value_num2: 80, unit: 'mmHg' }, { type: 'bp', value_num: 120, value_num2: 80, unit: 'MMHG' },
    // `unit` bleibt optional (#2429: die Grenzen gelten dann in der ersten Einheit).
    { type: 'mood', value_num: 3 }, { type: 'weight', value_num: 80 },
  ]) {
    const res = await call('POST', '/vitals', { ...body, measured_at: at });
    assert.equal(res.status, 201, JSON.stringify(body));
    assert.equal(res.body.data.unit, body.unit ?? null, 'gespeichert wie gesendet');
    assert.equal(res.body.data.value_num, body.value_num, 'nichts umgeschrieben');
  }
});

test('#2375: die harten Grenzen gelten am umgerechneten Wert', async () => {
  asA();
  const at = '2026-06-05T08:00';
  for (const body of [
    { type: 'weight', value_num: 700001, unit: 'g' },
    { type: 'weight', value_num: 150, unit: 'g' },
    { type: 'weight', value_num: 111, unit: 'stone' },
    { type: 'weight', value_num: 1551, unit: 'lbs' },
    { type: 'weight', value_num: 701, unit: 'KG' },
    { type: 'temp', value_num: 60, unit: 'C' },
    { type: 'temp', value_num: 116, unit: 'f' },
    { type: 'glucose', value_num: 5000, unit: 'mg/dl' },
    { type: 'bp', value_num: 400, value_num2: 80, unit: 'MMHG' },
  ]) {
    const res = await call('POST', '/vitals', { ...body, measured_at: at });
    assert.deepEqual([res.status, res.body.reason], [400, 'health_vital_out_of_range'], JSON.stringify(body));
  }
  for (const body of [
    { type: 'weight', value_num: 700000, unit: 'g' }, { type: 'weight', value_num: 200, unit: 'g' },
    { type: 'weight', value_num: 110, unit: 'stone' }, { type: 'weight', value_num: 1550, unit: 'lbs' },
    { type: 'temp', value_num: 115, unit: 'f' },
  ]) {
    const res = await call('POST', '/vitals', { ...body, measured_at: at });
    assert.equal(res.status, 201, JSON.stringify(body));
  }
});

test('#2375: eine Altzeile bleibt bearbeitbar, auch mit fremder Einheit oder unmoeglichem Wert', async () => {
  asA();
  const legacy = (type, value, unit) => db.prepare(`
    INSERT INTO health_vitals (user_id, type, value_num, unit, measured_at) VALUES (?, ?, ?, ?, '2020-03-01T08:00')
  `).run(userA, type, value, unit).lastInsertRowid;

  const id = legacy('weight', 90, 'furlong');
  let res = await call('PATCH', `/vitals/${id}`, { note: 'nur eine Notiz' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  res = await call('PATCH', `/vitals/${id}`, { value_num: 91, measured_at: '2020-03-02T08:00' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.unit, 'furlong', 'die Einheit bleibt, wie sie gespeichert ist');
  // Ein Client, der die ganze Zeile zurueckschickt, aendert die Einheit nicht.
  res = await call('PATCH', `/vitals/${id}`, { type: 'weight', unit: 'furlong', value_num: 92 });
  assert.equal(res.status, 200, JSON.stringify(res.body));

  res = await call('PATCH', `/vitals/${id}`, { unit: 'parsec' });
  assert.deepEqual([res.status, res.body.reason], [400, 'health_vital_unit_invalid']);
  res = await call('PATCH', `/vitals/${id}`, { type: 'height' });
  assert.deepEqual([res.status, res.body.reason], [400, 'health_vital_unit_invalid'], 'furlong bleibt unbekannt');
  assert.equal(db.prepare('SELECT unit FROM health_vitals WHERE id = ?').get(id).unit, 'furlong');

  // Umstellen auf eine bekannte Einheit ist der Weg heraus.
  res = await call('PATCH', `/vitals/${id}`, { unit: 'kg', value_num: 95.6 });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.unit, 'kg');

  // Die Umrechnung macht aus einer harmlosen Altzeile keine gesperrte: 9.000.000 g
  // war gespeichert, bevor Gramm eine Grenze hatte. Der Dialog schickt die Werte
  // unveraendert mit; erst ein neuer unmoeglicher Wert wird abgelehnt.
  const heavy = legacy('weight', 9000000, 'g');
  res = await call('PATCH', `/vitals/${heavy}`, { value_num: 9000000, value_num2: null, value_num3: null, note: 'Bestand' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  res = await call('PATCH', `/vitals/${heavy}`, { value_num: 8000000 });
  assert.deepEqual([res.status, res.body.reason], [400, 'health_vital_out_of_range']);
  res = await call('PATCH', `/vitals/${heavy}`, { value_num: 90000 });
  assert.equal(res.status, 200, JSON.stringify(res.body));

  const bp = db.prepare(`
    INSERT INTO health_vitals (user_id, type, value_num, value_num2, unit, measured_at)
    VALUES (?, 'bp', 16, 10, 'kPa', '2020-03-01T08:00')
  `).run(userA).lastInsertRowid;
  res = await call('PATCH', `/vitals/${bp}`, { note: 'Bestand', value_num: 17 });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.data.unit, 'kPa');
});

test('#2375: PATCH auf einer gueltigen Zeile prueft die Einheit und den Typwechsel', async () => {
  asA();
  const created = await call('POST', '/vitals', { type: 'weight', value_num: 80, unit: 'kg', measured_at: '2026-06-05T08:00' });
  const id = created.body.data.id;
  let res = await call('PATCH', `/vitals/${id}`, { unit: 'furlong' });
  assert.deepEqual([res.status, res.body.reason], [400, 'health_vital_unit_invalid']);
  res = await call('PATCH', `/vitals/${id}`, { unit: 'g' });
  assert.deepEqual([res.status, res.body.reason], [400, 'health_vital_out_of_range'], '80 g ist kein Gewicht');
  res = await call('PATCH', `/vitals/${id}`, { type: 'temp' });
  assert.deepEqual([res.status, res.body.reason], [400, 'health_vital_unit_invalid'], 'kg ist keine Temperatur');
  res = await call('PATCH', `/vitals/${id}`, { type: 'temp', unit: '°C', value_num: 37 });
  assert.equal(res.status, 200, JSON.stringify(res.body));
});

// #2429: die Grenzen stehen je Einheit, und eine Messung ohne Einheit fand
// keine - 6500 (kg) wurde gespeichert. Sie wird jetzt in der ersten Einheit der
// Messart GEPRUEFT; gespeichert bleibt, was kam (keine Einheit).
test('#2429: ohne Einheit gelten die Grenzen der ersten Einheit, gespeichert wird keine', async () => {
  asA();
  const at = '2026-06-05T08:00';
  const before = db.prepare('SELECT COUNT(*) AS n FROM health_vitals').get().n;
  for (const body of [
    { type: 'weight', value_num: 6500 },
    { type: 'weight', value_num: 6500, unit: null },
    { type: 'weight', value_num: 6500, unit: '' },
    { type: 'weight', value_num: 6500, unit: '   ' },
    { type: 'weight', value_num: 0 },
    { type: 'temp', value_num: 98.6 },
    { type: 'glucose', value_num: 5000 },
    { type: 'glucose', value_num: 5.5 },
  ]) {
    const res = await call('POST', '/vitals', { ...body, measured_at: at });
    assert.deepEqual([res.status, res.body.reason], [400, 'health_vital_out_of_range'], JSON.stringify(body));
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM health_vitals').get().n, before, 'nichts geschrieben');
  const named = await call('POST', '/vitals', { type: 'glucose', value_num: 5.5, measured_at: at });
  assert.match(named.body.error, /no unit.*mg\/dL/i, 'der Aufrufer erfaehrt, in welcher Einheit geprueft wurde');
  for (const body of [
    { type: 'weight', value_num: 80 }, { type: 'temp', value_num: 37 }, { type: 'glucose', value_num: 95 },
    { type: 'height', value_num: 180 }, { type: 'bp', value_num: 120, value_num2: 80 },
  ]) {
    const res = await call('POST', '/vitals', { ...body, measured_at: at });
    assert.deepEqual([res.status, res.body.data?.unit], [201, null], JSON.stringify(body));
  }
});

test('#2429: PATCH ohne Einheit prueft die Grenzen, eine Altzeile bleibt bearbeitbar', async () => {
  asA();
  const row = db.prepare(`INSERT INTO health_vitals (user_id, type, value_num, measured_at) VALUES (?, 'weight', 6500, '2020-03-01T08:00')`)
    .run(userA).lastInsertRowid;
  let res = await call('PATCH', `/vitals/${row}`, { value_num: 6500, note: 'Bestand' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  res = await call('PATCH', `/vitals/${row}`, { value_num: 6600 });
  assert.deepEqual([res.status, res.body.reason], [400, 'health_vital_out_of_range']);

  // Die Einheit zu leeren macht aus 1500 lb ein Gewicht, das niemand hat.
  const lb = await call('POST', '/vitals', { type: 'weight', value_num: 1500, unit: 'lb', measured_at: '2026-06-05T08:00' });
  res = await call('PATCH', `/vitals/${lb.body.data.id}`, { unit: null });
  assert.deepEqual([res.status, res.body.reason], [400, 'health_vital_out_of_range']);
});

// #2429: `type` war freier Text. "Weight" oder "hr" wurden gespeichert und von
// keiner Ansicht je gezeigt.
test('#2429: POST und PATCH nehmen nur eine bekannte Messart, Altzeilen bleiben bearbeitbar', async () => {
  asA();
  const at = '2026-06-05T08:00';
  const before = db.prepare('SELECT COUNT(*) AS n FROM health_vitals').get().n;
  for (const type of ['hr', 'Weight', 'constructor', '__proto__']) {
    const res = await call('POST', '/vitals', { type, value_num: 60, measured_at: at });
    // POST: die Liste steht im Schema, die Absage kommt vor der Route.
    assert.deepEqual([res.status, res.body.reason, res.body.fields], [400, 'validation', [{ path: 'body/type', rule: 'enum' }]], type);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM health_vitals').get().n, before, 'nichts geschrieben');

  const created = await call('POST', '/vitals', { type: 'weight', value_num: 80, unit: 'kg', measured_at: at });
  let res = await call('PATCH', `/vitals/${created.body.data.id}`, { type: 'hr' });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /type must be one of: bp, glucose, weight/);

  const old = db.prepare(`INSERT INTO health_vitals (user_id, type, value_num, unit, measured_at) VALUES (?, 'hr', 60, 'bpm', '2020-03-01T08:00')`)
    .run(userA).lastInsertRowid;
  res = await call('PATCH', `/vitals/${old}`, { type: 'hr', value_num: 61, note: 'Bestand' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
});

test('Vitals: PATCH prueft die Messung, wie sie danach stuende', async () => {
  asA();
  const created = await call('POST', '/vitals', {
    type: 'bp', value_num: 130, value_num2: 85, unit: 'mmHg', measured_at: '2026-06-06T08:00',
  });
  assert.equal(created.status, 201);
  const res = await call('PATCH', `/vitals/${created.body.data.id}`, { value_num2: 140 });
  assert.equal(res.status, 400);
  assert.equal(res.body.reason, 'health_vital_bp_order');
  const ok = await call('PATCH', `/vitals/${created.body.data.id}`, { value_num2: 90 });
  assert.equal(ok.status, 200);
});

// ========================================================
// Medikamente + Schedules + Logs
// ========================================================

let medId, scheduleId, logId;

test('Medications: POST erstellt Medikament mit Defaults active=1/prn=0', async () => {
  asA();
  const res = await call('POST', '/medications', {
    name: 'Ibuprofen', dosage_text: '400mg', form: 'pill', stock_qty: 20, stock_unit: 'Stk', refill_threshold: 5,
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.name, 'Ibuprofen');
  assert.equal(res.body.data.active, 1);
  assert.equal(res.body.data.prn, 0);
  assert.equal(res.body.data.stock_qty, 20);
  medId = res.body.data.id;
});

test('Medications: POST ohne name → 400', async () => {
  asA();
  const res = await call('POST', '/medications', { dosage_text: 'x' });
  assert.equal(res.status, 400);
});

test('Medications: active-Filter', async () => {
  asA();
  await call('POST', '/medications', { name: 'Altmedikament', active: false });
  const active = await call('GET', '/medications?active=true');
  assert.ok(active.body.data.every((m) => m.active === 1));
  const inactive = await call('GET', '/medications?active=false');
  assert.equal(inactive.body.data.length, 1);
  assert.equal(inactive.body.data[0].name, 'Altmedikament');
});

test('Medications: Bob sieht Alices privates Medikament nicht', async () => {
  asB();
  const res = await call('GET', '/medications');
  assert.equal(res.body.data.length, 0);
});

test('Schedules: POST fügt Zeitfenster hinzu', async () => {
  asA();
  const res = await call('POST', `/medications/${medId}/schedules`, {
    time_of_day: '08:00', days_mask: 127, dose_qty: 1,
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.time_of_day, '08:00');
  assert.equal(res.body.data.days_mask, 127);
  scheduleId = res.body.data.id;
});

test('Schedules: ungültige days_mask → 400', async () => {
  asA();
  const res = await call('POST', `/medications/${medId}/schedules`, { time_of_day: '09:00', days_mask: 200 });
  assert.equal(res.status, 400);
});

test('Schedules: POST ohne time_of_day → 400', async () => {
  asA();
  const res = await call('POST', `/medications/${medId}/schedules`, { dose_qty: 1 });
  assert.equal(res.status, 400);
});

test('Schedules: Bob kann kein Zeitfenster zu Alices Med hinzufügen → 404', async () => {
  asB();
  const res = await call('POST', `/medications/${medId}/schedules`, { time_of_day: '10:00' });
  assert.equal(res.status, 404);
});

test('Schedules: GET listet, PATCH und DELETE durch Eigentümer', async () => {
  asA();
  const list = await call('GET', `/medications/${medId}/schedules`);
  assert.equal(list.body.data.length, 1);
  const patch = await call('PATCH', `/schedules/${scheduleId}`, { active: false, days_mask: null });
  assert.equal(patch.status, 200);
  assert.equal(patch.body.data.active, 0);
  assert.equal(patch.body.data.days_mask, null);
  const del = await call('DELETE', `/schedules/${scheduleId}`);
  assert.equal(del.status, 204);
});

test('Logs: POST erstellt Dosis-Eintrag (status null: pending)', async () => {
  asA();
  // `status` ist seit #2810 Pflicht; `null` steht weiter fuer pending.
  const res = await call('POST', `/medications/${medId}/logs`, {
    scheduled_at: '2026-06-04T08:00', status: null,
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.status, 'pending');
  logId = res.body.data.id;
});

test('Logs: POST mit pending oder skipped verwirft eine mitgeschickte Einnahmezeit', async () => {
  // Dieselbe Regel wie PATCH und skip: die Zeit gehoert zum Status. Ein
  // "steht aus" oder "nicht genommen" mit Einnahmezeit stuende sonst so im Export.
  asA();
  for (const status of ['pending', 'skipped']) {
    const res = await call('POST', `/medications/${medId}/logs`, {
      status, scheduled_at: '2026-06-03T08:00', taken_at: '2026-06-03T08:05',
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.status, status);
    assert.equal(res.body.data.taken_at, null, `${status} darf keine Einnahmezeit tragen`);
    db.prepare('DELETE FROM medication_logs WHERE id = ?').run(res.body.data.id);
  }
});

test('Logs: take markiert genommen und setzt taken_at', async () => {
  asA();
  const res = await call('POST', `/logs/${logId}/take`, { taken_at: '2026-06-04T08:05' });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.status, 'taken');
  assert.equal(res.body.data.taken_at, '2026-06-04T08:05');
});

test('Logs: skip markiert übersprungen und löscht taken_at', async () => {
  asA();
  const res = await call('POST', `/logs/${logId}/skip`);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.status, 'skipped');
  assert.equal(res.body.data.taken_at, null);
});

test('Logs: Bob kann Alices Dosis nicht take → 404', async () => {
  asB();
  const res = await call('POST', `/logs/${logId}/take`);
  assert.equal(res.status, 404);
});

// --------------------------------------------------------
// Korrigieren und Zurücknehmen (#701)
//
// Vorher gab es nur take/skip, also zwei Einbahnstraßen: ein Fehlgriff blieb
// stehen, und zwar nicht nur in der App - die falsche Uhrzeit steht genauso im
// Export, den jemand einer Ärztin hinlegt.
// --------------------------------------------------------

test('Logs: PATCH korrigiert die Einnahmezeit', async () => {
  asA();
  await call('POST', `/logs/${logId}/take`, { taken_at: '2026-06-04T08:05' });
  const res = await call('PATCH', `/logs/${logId}`, { taken_at: '2026-06-04T07:40' });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.status, 'taken', 'Ohne status-Feld bleibt der Stand, was er war');
  assert.equal(res.body.data.taken_at, '2026-06-04T07:40');
});

test('Logs: PATCH auf pending nimmt das Abhaken zurück und räumt die Uhrzeit ab', async () => {
  asA();
  const res = await call('PATCH', `/logs/${logId}`, { status: 'pending' });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.status, 'pending');
  assert.equal(res.body.data.taken_at, null,
    'Ein „steht aus" mit Einnahmezeit wäre ein Eintrag, der sich selbst widerspricht');
});

test('Logs: PATCH auf taken ohne Uhrzeit setzt eine, statt eine leere Angabe zu speichern', async () => {
  asA();
  const res = await call('PATCH', `/logs/${logId}`, { status: 'taken' });
  assert.equal(res.status, 200);
  assert.ok(res.body.data.taken_at, 'genommen ohne Zeitpunkt ist keine Aufzeichnung');
});

test('Logs: PATCH mit unbekanntem Status → 400', async () => {
  asA();
  const res = await call('PATCH', `/logs/${logId}`, { status: 'vielleicht' });
  assert.equal(res.status, 400);
});

test('Logs: Bob kann Alices Dosis weder korrigieren noch löschen → 404', async () => {
  asB();
  assert.equal((await call('PATCH', `/logs/${logId}`, { status: 'pending' })).status, 404);
  assert.equal((await call('DELETE', `/logs/${logId}`)).status, 404);
});

test('Logs: ein Eintrag ohne Zeitplan lässt sich löschen', async () => {
  asA();
  const created = await call('POST', `/medications/${medId}/logs`, {
    status: 'taken', taken_at: '2026-06-05T14:00',
  });
  const adHocId = created.body.data.id;
  const res = await call('DELETE', `/logs/${adHocId}`);
  assert.equal(res.status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM medication_logs WHERE id = ?').get(adHocId).c, 0);
});

test('Logs: ein geplanter Eintrag lässt sich nicht löschen, nur zurücknehmen', async () => {
  // Der Scheduler legt ihn beim nächsten Lauf wieder an, weil die Dosis
  // weiterhin für diesen Zeitpunkt geplant ist. Das Löschen sähe aus wie ein
  // Erfolg und wäre eine Rückkehr auf Raten.
  asA();
  const sched = await call('POST', `/medications/${medId}/schedules`, { time_of_day: '08:00' });
  const created = await call('POST', `/medications/${medId}/logs`, {
    schedule_id: sched.body.data.id, scheduled_at: '2026-06-06T08:00', status: 'taken',
    taken_at: '2026-06-06T08:03',
  });
  const plannedId = created.body.data.id;

  const res = await call('DELETE', `/logs/${plannedId}`);
  assert.equal(res.status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM medication_logs WHERE id = ?').get(plannedId).c, 1);

  const undone = await call('PATCH', `/logs/${plannedId}`, { status: 'pending' });
  assert.equal(undone.status, 200);
  assert.equal(undone.body.data.status, 'pending');
});

// --------------------------------------------------------
// Bedarfsmedikation (#700)
// --------------------------------------------------------

test('PRN: Mindestabstand und Bedarfsdosis werden gespeichert und geändert', async () => {
  asA();
  const created = await call('POST', '/medications', {
    name: 'Excedrin', prn: true, min_interval_hours: 6, prn_dose_qty: 2,
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.prn, 1);
  assert.equal(created.body.data.min_interval_hours, 6);
  assert.equal(created.body.data.prn_dose_qty, 2);

  // Halbe Stunden kommen auf Beipackzetteln vor - der Wert ist deshalb REAL.
  const patched = await call('PATCH', `/medications/${created.body.data.id}`, { min_interval_hours: 4.5 });
  assert.equal(patched.body.data.min_interval_hours, 4.5);

  // Und wieder abräumen, wenn der Bedarfshaken fällt.
  const cleared = await call('PATCH', `/medications/${created.body.data.id}`, {
    prn: false, min_interval_hours: null, prn_dose_qty: null,
  });
  assert.equal(cleared.body.data.min_interval_hours, null);
  assert.equal(cleared.body.data.prn_dose_qty, null);
});

test('PRN: ein unmöglicher Mindestabstand wird abgewiesen', async () => {
  asA();
  // 0 und negativ ergäben einen Countdown, der immer abgelaufen ist; alles über
  // vier Wochen beschreibt keine Bedarfsdosis mehr, sondern einen Zeitplan.
  for (const value of [0, -1, 24 * 29, 'bald']) {
    const res = await call('POST', '/medications', { name: 'Kaputt', prn: true, min_interval_hours: value });
    assert.equal(res.status, 400, `min_interval_hours=${value} hätte 400 geben müssen`);
  }
});

test('PRN: eine Dosis ohne Zeitplan taucht in ihrem Zeitraum auf', async () => {
  // Der Kern von #700: Ein Bedarfsmedikament hat keinen Zeitplan, also ist
  // `scheduled_at` NULL - und ein Vergleich mit NULL ist unbekannt. Vorher fiel
  // die Dosis damit aus JEDEM Zeitraum heraus, war also weder im Protokoll zu
  // finden noch als Grundlage für den Countdown zu lesen.
  asA();
  const med = await call('POST', '/medications', { name: 'Bedarfsmittel', prn: true, min_interval_hours: 6 });
  const id = med.body.data.id;

  const logged = await call('POST', `/medications/${id}/logs`, {
    status: 'taken', taken_at: '2026-06-10T12:40',
  });
  assert.equal(logged.status, 201);
  assert.equal(logged.body.data.scheduled_at, null);

  const inRange = await call('GET', `/medications/${id}/logs?from=2026-06-10T00:00&to=2026-06-10T23:59`);
  assert.equal(inRange.body.data.length, 1);
  assert.equal(inRange.body.data[0].taken_at, '2026-06-10T12:40');

  // Und außerhalb ihres Tages bleibt sie draußen - der Filter ist nicht bloß
  // durchlässig geworden.
  const outside = await call('GET', `/medications/${id}/logs?from=2026-06-11T00:00&to=2026-06-11T23:59`);
  assert.equal(outside.body.data.length, 0);
});

test('PRN: die letzte Minute des Tages fällt nicht aus ihrem Tag', async () => {
  // In derselben Spalte liegen zwei Schreibweisen: Wanduhrzeit ohne Zone und
  // ISO mit 'Z' und Sekunden. Ohne den Schnitt auf Minuten wäre '…T23:59:30Z'
  // größer als die Obergrenze '…T23:59'.
  asA();
  const med = await call('POST', '/medications', { name: 'Spätdosis', prn: true });
  const id = med.body.data.id;
  db.prepare(
    "INSERT INTO medication_logs (medication_id, status, taken_at, created_at) VALUES (?, 'taken', NULL, ?)"
  ).run(id, '2026-06-12T23:59:30Z');

  const res = await call('GET', `/medications/${id}/logs?from=2026-06-12T00:00&to=2026-06-12T23:59`);
  assert.equal(res.body.data.length, 1);
});

test('Medications: DELETE kaskadiert Logs (kein Fremdzugriff mehr)', async () => {
  asA();
  const del = await call('DELETE', `/medications/${medId}`);
  assert.equal(del.status, 204);
  const logs = db.prepare('SELECT COUNT(*) AS c FROM medication_logs WHERE medication_id = ?').get(medId);
  assert.equal(logs.c, 0);
});

// ========================================================
// Laborwerte
// ========================================================

let reportId;

test('Labs: POST erstellt Befund mit Analyten + Flag-Ableitung', async () => {
  asA();
  const res = await call('POST', '/labs', {
    report_date: '2026-05-20', lab_name: 'Hausarzt', visibility: 'family',
    results: [
      { analyte: 'Hämoglobin', value_num: 12, unit: 'g/dL', ref_low: 13, ref_high: 17 },   // low
      { analyte: 'Ferritin', value_num: 100, unit: 'ng/mL', ref_low: 30, ref_high: 300 },   // normal
      { analyte: 'CRP', value_num: 8, unit: 'mg/L', ref_low: 0, ref_high: 5 },               // high
    ],
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.results.length, 3);
  const byName = Object.fromEntries(res.body.data.results.map((r) => [r.analyte, r.flag]));
  assert.equal(byName['Hämoglobin'], 'low');
  assert.equal(byName['Ferritin'], 'normal');
  assert.equal(byName['CRP'], 'high');
  reportId = res.body.data.id;
});

test('Labs: POST ohne report_date → 400', async () => {
  asA();
  const res = await call('POST', '/labs', { lab_name: 'X' });
  assert.equal(res.status, 400);
});

test('Labs: GET listet Befunde mit results; family für Bob sichtbar', async () => {
  asB();
  const res = await call('GET', '/labs');
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 1);
  assert.equal(res.body.data[0].results.length, 3);
});

test('Labs: GET :id durch Bob (family) erlaubt, PATCH durch Bob → 404', async () => {
  asB();
  const get = await call('GET', `/labs/${reportId}`);
  assert.equal(get.status, 200);
  const patch = await call('PATCH', `/labs/${reportId}`, { lab_name: 'Hack' });
  assert.equal(patch.status, 404);
});

test('Labs: POST /results fügt Analyt hinzu, DELETE entfernt ihn', async () => {
  asA();
  const add = await call('POST', `/labs/${reportId}/results`, {
    analyte: 'Vitamin D', value_num: 25, unit: 'ng/mL', ref_low: 30, ref_high: 100,
  });
  assert.equal(add.status, 201);
  assert.equal(add.body.data.flag, 'low');
  const del = await call('DELETE', `/results/${add.body.data.id}`);
  assert.equal(del.status, 204);
});

test('Labs: PATCH /results korrigiert einen Analyt und leitet das Flag neu ab (R8 H9)', async () => {
  asA();
  const add = await call('POST', `/labs/${reportId}/results`, {
    analyte: 'Vitamin B12', value_num: 90, unit: 'pg/mL', ref_low: 200, ref_high: 900,
  });
  assert.equal(add.status, 201);
  assert.equal(add.body.data.flag, 'low');
  const patch = await call('PATCH', `/results/${add.body.data.id}`, { value_num: 390 });
  assert.equal(patch.status, 200, 'ein Tippfehler laesst sich korrigieren, statt die Zeile zu loeschen');
  assert.equal(patch.body.data.value_num, 390);
  assert.equal(patch.body.data.analyte, 'Vitamin B12', 'nicht genannte Felder bleiben');
  assert.equal(patch.body.data.unit, 'pg/mL');
  assert.equal(patch.body.data.flag, 'normal', 'das Urteil folgt dem neuen Wert, nicht dem alten Flag');

  const leer = await call('PATCH', `/results/${add.body.data.id}`, { analyte: '' });
  assert.equal(leer.status, 400, 'die zusammengefuehrte Zeile wird wie beim Anlegen geprueft');

  asB();
  const fremd = await call('PATCH', `/results/${add.body.data.id}`, { value_num: 1 });
  assert.equal(fremd.status, 404, 'fremde Befunde bleiben unbeschreibbar');
  asA();
  await call('DELETE', `/results/${add.body.data.id}`);
});

test('Labs: PATCH /results behaelt ein gesetztes Flag, solange Wert und Referenz bleiben', async () => {
  // Ein per POST ausdruecklich markierter Analyt ohne Referenzbereich: ein
  // Teil-Update, das Wert und Bereich nicht anfasst, darf das Urteil nicht
  // loeschen - der Bearbeiten-Dialog hat kein Flag-Feld, es waere verloren.
  asA();
  const add = await call('POST', `/labs/${reportId}/results`, {
    analyte: 'TSH', value_num: 7.1, flag: 'high',
  });
  assert.equal(add.status, 201);
  assert.equal(add.body.data.flag, 'high');
  const unit = await call('PATCH', `/results/${add.body.data.id}`, { unit: 'mU/L' });
  assert.equal(unit.status, 200);
  assert.equal(unit.body.data.flag, 'high', 'eine Einheitenkorrektur loescht das Flag nicht');
  // Der App-Dialog schickt leere Felder als null mit: dieselbe Zeile, nichts geaendert.
  const dialog = await call('PATCH', `/results/${add.body.data.id}`, {
    unit: 'mU/L', ref_low: null, ref_high: null, analyte: 'TSH', value_num: 7.1,
  });
  assert.equal(dialog.body.data.flag, 'high', 'Speichern ohne Wert- oder Bereichsaenderung behaelt das Flag');
  // Aendert sich der Wert, gilt das Urteil ueber den alten Wert nicht mehr.
  const neu = await call('PATCH', `/results/${add.body.data.id}`, { value_num: 2.0, ref_low: 0.4, ref_high: 4 });
  assert.equal(neu.body.data.flag, 'normal');
  await call('DELETE', `/results/${add.body.data.id}`);
});

test('Labs: PATCH /results leert keinen gespeicherten Messwert', async () => {
  asA();
  const add = await call('POST', `/labs/${reportId}/results`, { analyte: 'Ferritin', value_num: 45, unit: 'ng/mL' });
  assert.equal(add.status, 201);
  for (const leer of [null, '']) {
    const res = await call('PATCH', `/results/${add.body.data.id}`, { value_num: leer });
    assert.equal(res.status, 400, `value_num ${JSON.stringify(leer)} ueberschreibt keinen vorhandenen Wert`);
  }
  const bleibt = await call('PATCH', `/results/${add.body.data.id}`, { unit: 'ug/L' });
  assert.equal(bleibt.body.data.value_num, 45);
  // Ein Analyt, der nie einen Wert hatte, darf ohne Wert bleiben.
  const ohne = await call('POST', `/labs/${reportId}/results`, { analyte: 'Befund folgt' });
  assert.equal(ohne.status, 201);
  const korr = await call('PATCH', `/results/${ohne.body.data.id}`, { analyte: 'Befund ausstehend', value_num: null });
  assert.equal(korr.status, 200);
  assert.equal(korr.body.data.value_num, null);
  await call('DELETE', `/results/${add.body.data.id}`);
  await call('DELETE', `/results/${ohne.body.data.id}`);
});

test('Labs: Bob kann Analyt nicht hinzufügen → 404', async () => {
  asB();
  const res = await call('POST', `/labs/${reportId}/results`, { analyte: 'X', value_num: 1 });
  assert.equal(res.status, 404);
});

test('Labs: DELETE Befund kaskadiert Analyten', async () => {
  asA();
  const del = await call('DELETE', `/labs/${reportId}`);
  assert.equal(del.status, 204);
  const results = db.prepare('SELECT COUNT(*) AS c FROM health_lab_results WHERE report_id = ?').get(reportId);
  assert.equal(results.c, 0);
});

// ========================================================
// Aktivitäten
// ========================================================

test('Activities: POST/GET/PATCH/DELETE durch Eigentümer', async () => {
  asA();
  const create = await call('POST', '/activities', {
    type: 'run', duration_min: 30, distance_km: 5, performed_at: '2026-06-05T18:00',
  });
  assert.equal(create.status, 201);
  assert.equal(create.body.data.type, 'run');
  const id = create.body.data.id;

  const list = await call('GET', '/activities');
  assert.equal(list.body.data.length, 1);

  const patch = await call('PATCH', `/activities/${id}`, { duration_min: 45 });
  assert.equal(patch.status, 200);
  assert.equal(patch.body.data.duration_min, 45);

  const del = await call('DELETE', `/activities/${id}`);
  assert.equal(del.status, 204);
});

test('Activities: Scoping — Bob sieht Alices private Aktivität nicht', async () => {
  asA();
  await call('POST', '/activities', { type: 'walk', duration_min: 20, performed_at: '2026-06-06T09:00' });
  asB();
  const res = await call('GET', '/activities');
  assert.equal(res.body.data.length, 0);
});

test('Activities: POST ohne performed_at → 400', async () => {
  asA();
  const res = await call('POST', '/activities', { type: 'run', duration_min: 10 });
  assert.equal(res.status, 400);
});

// ========================================================
// CSV-Export
// ========================================================

async function callCsv(path) {
  const res = await fetch(`${base}${path}`, { method: 'GET' });
  const text = await res.text();
  return {
    status: res.status,
    contentType: res.headers.get('content-type'),
    disposition: res.headers.get('content-disposition'),
    text,
  };
}

test('Export vitals: text/csv-Header, Attachment, Header-Zeile + eigene Daten', async () => {
  asA();
  await call('POST', '/vitals', { type: 'weight', value_num: 77, unit: 'kg', measured_at: '2026-06-20T08:00', note: 'exp-marker-A' });
  const res = await callCsv('/export/vitals');
  assert.equal(res.status, 200);
  assert.match(res.contentType, /text\/csv/);
  assert.match(res.disposition, /attachment; filename="health-vitals/);
  assert.ok(res.text.includes('"measured_at","type","value_num"'));
  assert.ok(res.text.includes('exp-marker-A'));
});

test('Export vitals: Scoping — Bob sieht Alices private Zeile nicht', async () => {
  asB();
  const res = await callCsv('/export/vitals');
  assert.equal(res.status, 200);
  assert.ok(!res.text.includes('exp-marker-A'));
});

test('Export vitals: Zeitraum-Filter greift', async () => {
  asA();
  await call('POST', '/vitals', { type: 'weight', value_num: 70, unit: 'kg', measured_at: '2020-01-01T08:00', note: 'exp-old-marker' });
  const inRange = await callCsv('/export/vitals?from=2026-01-01&to=2026-12-31');
  assert.ok(!inRange.text.includes('exp-old-marker'));
  const all = await callCsv('/export/vitals');
  assert.ok(all.text.includes('exp-old-marker'));
});

test('Export meds-logs: enthält Medikamentenname und Status', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'ExportMed-Zed' });
  const medId = med.body.data.id;
  await call('POST', `/medications/${medId}/logs`, { status: 'taken', scheduled_at: '2026-06-21T08:00', taken_at: '2026-06-21T08:05', dose_qty: 1 });
  const res = await callCsv('/export/meds-logs');
  assert.equal(res.status, 200);
  assert.match(res.contentType, /text\/csv/);
  assert.ok(res.text.includes('"scheduled_at","medication","status"'));
  assert.ok(res.text.includes('ExportMed-Zed'));
  assert.ok(res.text.includes('"taken"'));
});

test('Export labs: eine Zeile je Analyt', async () => {
  asA();
  await call('POST', '/labs', {
    report_date: '2026-06-22', lab_name: 'ExportLab-Q', visibility: 'private',
    results: [
      { analyte: 'ExpHb', value_num: 14, unit: 'g/dL', ref_low: 13, ref_high: 17 },
      { analyte: 'ExpGlc', value_num: 90, unit: 'mg/dL' },
    ],
  });
  const res = await callCsv('/export/labs');
  assert.equal(res.status, 200);
  assert.ok(res.text.includes('ExpHb'));
  assert.ok(res.text.includes('ExpGlc'));
});

// ========================================================
// ZYKLUS (Menstruation)
// ========================================================

test('Cycle: Periode anlegen, lesen, patchen, löschen', async () => {
  asA();
  const created = await call('POST', '/cycle/periods', { start_date: '2026-05-01', end_date: '2026-05-05', note: 'cycle-marker-A' });
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  assert.equal(created.body.data.visibility, 'private');

  const list = await call('GET', '/cycle/periods');
  assert.ok(list.body.data.some((p) => p.id === id));

  const patched = await call('PATCH', `/cycle/periods/${id}`, { end_date: '2026-05-06' });
  assert.equal(patched.body.data.end_date, '2026-05-06');

  const del = await call('DELETE', `/cycle/periods/${id}`);
  assert.equal(del.status, 204);
});

test('Cycle: end_date vor start_date wird abgelehnt', async () => {
  asA();
  const res = await call('POST', '/cycle/periods', { start_date: '2026-05-10', end_date: '2026-05-01' });
  assert.equal(res.status, 400);
});

test('Cycle: Scoping — Bob sieht Alices private Periode nicht, family schon', async () => {
  asA();
  const priv = await call('POST', '/cycle/periods', { start_date: '2026-06-01', note: 'cycle-priv-A' });
  const fam = await call('POST', '/cycle/periods', { start_date: '2026-06-02', visibility: 'family', note: 'cycle-fam-A' });
  asB();
  const asBob = await call('GET', `/cycle/periods?user_id=${userA}`);
  const ids = asBob.body.data.map((p) => p.id);
  assert.ok(ids.includes(fam.body.data.id));
  assert.ok(!ids.includes(priv.body.data.id));
  // Fremde Periode darf Bob nicht ändern/löschen (404 statt Fremdzugriff).
  const forbidden = await call('PATCH', `/cycle/periods/${priv.body.data.id}`, { note: 'hack' });
  assert.equal(forbidden.status, 404);
});

test('Cycle-Log: Upsert je Person/Tag (zweiter POST aktualisiert)', async () => {
  asA();
  const first = await call('POST', '/cycle/logs', wholeDay({ log_date: '2026-05-02', flow: 'light', symptoms: ['cramps', 'fatigue'], mood: 'sad' }));
  assert.equal(first.status, 201);
  assert.equal(first.body.data.flow, 'light');
  // symptoms ist seit Phase 2 {key, intensity}[] statt einer Komma-Zeile - das
  // alte String-Array-Format bleibt als Eingabe gültig, ergibt aber
  // intensity: null (die gab es vor Phase 2 nicht).
  assert.deepEqual(first.body.data.symptoms, [{ key: 'cramps', intensity: null }, { key: 'fatigue', intensity: null }]);
  const firstId = first.body.data.id;

  const second = await call('POST', '/cycle/logs', wholeDay({ log_date: '2026-05-02', flow: 'heavy', symptoms: [{ key: 'cramps', intensity: 2 }] }));
  assert.equal(second.body.data.id, firstId); // gleiche Zeile
  assert.equal(second.body.data.flow, 'heavy');
  // Voller Ersatz, kein Merge: 'fatigue' aus dem ersten POST ist weg.
  assert.deepEqual(second.body.data.symptoms, [{ key: 'cramps', intensity: 2 }]);

  const list = await call('GET', '/cycle/logs');
  assert.equal(list.body.data.filter((l) => l.log_date === '2026-05-02').length, 1);
});

test('Cycle-Log: ungültiger Flow-Wert wird abgelehnt', async () => {
  asA();
  const res = await call('POST', '/cycle/logs', wholeDay({ log_date: '2026-05-03', flow: 'gushing' }));
  assert.equal(res.status, 400);
});

test('Cycle-Settings: Default ohne Zeile, dann Upsert', async () => {
  asB();
  const def = await call('GET', '/cycle/settings');
  assert.equal(def.status, 200);
  assert.equal(def.body.data.luteal_length, 14);
  assert.equal(def.body.data.cycle_length_avg, null);

  const saved = await call('PUT', '/cycle/settings', wholeSettings({ cycle_length_avg: 30, period_length_avg: 6, luteal_length: 13, track_fertility: false }));
  assert.equal(saved.body.data.cycle_length_avg, 30);
  assert.equal(saved.body.data.track_fertility, 0);

  const reread = await call('GET', '/cycle/settings');
  assert.equal(reread.body.data.cycle_length_avg, 30);
});

test('Cycle-Settings: Werte außerhalb des Bereichs werden abgelehnt', async () => {
  asA();
  const res = await call('PUT', '/cycle/settings', wholeSettings({ cycle_length_avg: 99 }));
  assert.equal(res.status, 400);
});

test('Cycle-Settings: Schwangerschafts-Modus + Entbindungstermin (#450)', async () => {
  asB();
  const def = await call('GET', '/cycle/settings');
  assert.equal(def.body.data.pregnancy_mode, 0);
  assert.equal(def.body.data.pregnancy_due_date, null);

  const saved = await call('PUT', '/cycle/settings', wholeSettings({ pregnancy_mode: true, pregnancy_due_date: '2027-01-15' }));
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.pregnancy_mode, 1);
  assert.equal(saved.body.data.pregnancy_due_date, '2027-01-15');

  // Modus aus → Termin bleibt erhalten (nur im aktiven Modus genutzt), damit
  // versehentliches Umschalten die Eingabe nicht löscht.
  const off = await call('PUT', '/cycle/settings', wholeSettings({ pregnancy_mode: false, pregnancy_due_date: '2027-01-15' }));
  assert.equal(off.body.data.pregnancy_mode, 0);
  assert.equal(off.body.data.pregnancy_due_date, '2027-01-15');
});

test('Cycle-Settings: ungültiges Entbindungsdatum wird abgelehnt', async () => {
  asA();
  const res = await call('PUT', '/cycle/settings', wholeSettings({ pregnancy_mode: true, pregnancy_due_date: '15.01.2027' }));
  assert.equal(res.status, 400);
});

test('Cycle-Settings: default_visibility – Default privat, Upsert, Validierung (#550)', async () => {
  asB();
  const def = await call('GET', '/cycle/settings');
  assert.equal(def.body.data.default_visibility, 'private');

  const saved = await call('PUT', '/cycle/settings', wholeSettings({ default_visibility: 'family' }));
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.default_visibility, 'family');

  const bad = await call('PUT', '/cycle/settings', wholeSettings({ default_visibility: 'public' }));
  assert.equal(bad.status, 400);
});

test('Cycle-Settings: neue Felder - Default, Upsert (Verhütung, Perimenopause, PMS)', async () => {
  asB();
  const def = await call('GET', '/cycle/settings');
  assert.equal(def.body.data.contraception, null);
  assert.equal(def.body.data.perimenopause_mode, 0);
  assert.equal(def.body.data.show_pms, 1);
  assert.equal(def.body.data.notify_partner_user_id, null);
  assert.equal(def.body.data.notify_partner_days_before, null);

  const saved = await call('PUT', '/cycle/settings', wholeSettings({
    contraception: 'hormonal_iud', perimenopause_mode: true, show_pms: false,
  }));
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.contraception, 'hormonal_iud');
  assert.equal(saved.body.data.perimenopause_mode, 1);
  assert.equal(saved.body.data.show_pms, 0);

  const reread = await call('GET', '/cycle/settings');
  assert.equal(reread.body.data.contraception, 'hormonal_iud');
});

test('Cycle-Settings: ungültiger contraception-Wert wird abgelehnt', async () => {
  asB();
  const res = await call('PUT', '/cycle/settings', wholeSettings({ contraception: 'herbal' }));
  assert.equal(res.status, 400);
});

test('Cycle-Settings: Partner-Benachrichtigung - gültiges Haushaltsmitglied, dann per null wieder gelöscht', async () => {
  asA();
  const saved = await call('PUT', '/cycle/settings', wholeSettings({
    notify_partner_user_id: userB, notify_partner_days_before: 2,
  }));
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.notify_partner_user_id, userB);
  assert.equal(saved.body.data.notify_partner_days_before, 2);

  // Diese Route ersetzt vollständig (wie jedes andere Feld hier). Seit #2810
  // ist ein PUT ohne das Feld ein 400, der den Partner stehen laesst; geraeumt
  // wird er mit `null`.
  const missing = await call('PUT', '/cycle/settings', {});
  assert.equal(missing.status, 400);
  assert.equal(db.prepare('SELECT notify_partner_user_id FROM cycle_settings WHERE user_id = ?').get(userA).notify_partner_user_id, userB);
  const cleared = await call('PUT', '/cycle/settings', wholeSettings({}));
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.data.notify_partner_user_id, null);
});

test('Cycle-Settings: PUT liefert eligible_partners mit, damit zwei Saves hintereinander den Partner nicht verlieren', async () => {
  asA();
  const first = await call('PUT', '/cycle/settings', wholeSettings({
    notify_partner_user_id: userB, notify_partner_days_before: 2,
  }));
  assert.equal(first.status, 200);
  assert.ok(Array.isArray(first.body.data.eligible_partners), 'PUT muss eligible_partners wie GET mitliefern');
  assert.ok(first.body.data.eligible_partners.some((p) => p.id === userB));

  // Zweiter Save wie es das Frontend tatsaechlich tut: das im Speicher
  // gehaltene cycle.settings-Objekt (aus der ersten Antwort) wird vollstaendig
  // erneut gesendet, nur ein unbeteiligtes Feld (show_pms) aendert sich. Ohne
  // eligible_partners in der ersten Antwort waere die Partner-Auswahl im
  // Modal beim erneuten Oeffnen leer gewesen und ein Save haette
  // notify_partner_user_id stillschweigend auf null gesetzt.
  const second = await call('PUT', '/cycle/settings', wholeSettings({
    notify_partner_user_id: first.body.data.notify_partner_user_id,
    notify_partner_days_before: first.body.data.notify_partner_days_before,
    show_pms: false,
  }));
  assert.equal(second.status, 200);
  assert.equal(second.body.data.notify_partner_user_id, userB, 'der Partner muss den zweiten Save unveraendert ueberleben');
  assert.equal(second.body.data.show_pms, 0);
  assert.ok(Array.isArray(second.body.data.eligible_partners), 'auch die zweite Antwort muss eligible_partners tragen');
  assert.ok(second.body.data.eligible_partners.some((p) => p.id === userB));
});

test('Cycle-Settings: notify_partner_user_id lehnt eine unbekannte Person ab (400)', async () => {
  asA();
  const res = await call('PUT', '/cycle/settings', wholeSettings({ notify_partner_user_id: 999999 }));
  assert.equal(res.status, 400);
});

test('Cycle-Settings: notify_partner_user_id lehnt einen nicht-numerischen Wert ab (400), statt ihn wie parseInt() vorne abzuschneiden', async () => {
  asA();
  // Der Praefix ist absichtlich Bobs echte (gueltige) user_id: parseInt()
  // wuerde still `${userB}` lesen und die eigentlich unsinnige Eingabe als
  // gueltigen, sogar berechtigten Partner akzeptieren - Number.isInteger()
  // auf Number(...) muss den Wert als Ganzes ablehnen.
  const res = await call('PUT', '/cycle/settings', wholeSettings({ notify_partner_user_id: `${userB}abc` }));
  assert.equal(res.status, 400);
});

test('Cycle-Settings: notify_partner_user_id lehnt die aufrufende Person selbst ab (400)', async () => {
  asA();
  const res = await call('PUT', '/cycle/settings', wholeSettings({ notify_partner_user_id: userA }));
  assert.equal(res.status, 400);
});

test('Cycle-Settings: notify_partner_days_before außerhalb 0-14 wird abgelehnt', async () => {
  asA();
  const res = await call('PUT', '/cycle/settings', wholeSettings({ notify_partner_user_id: userB, notify_partner_days_before: 30 }));
  assert.equal(res.status, 400);
});

// eligible_partners - nur wer die Meldung tatsaechlich bekaeme
// (Haushaltsmitglied, Health-Zugriff, kein Kind), nie die aufrufende Person
// selbst.
const userChild = db.prepare(`INSERT INTO users (username, display_name, password_hash, role, family_role)
  VALUES ('junior', 'Junior', '$2b$12$x', 'member', 'child')`).run().lastInsertRowid;
const userNoHealth = db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('nora', 'Nora', '$2b$12$x', 'member')`).run().lastInsertRowid;
db.prepare(`INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
  VALUES ('user', ?, 'module', 'health', 'none')`).run(String(userNoHealth));

test('Cycle-Settings: eligible_partners nennt Haushaltsmitglieder mit Health-Zugriff, nie sich selbst, nie Kinder, nie Health-gesperrte', async () => {
  asA();
  const res = await call('GET', '/cycle/settings');
  assert.equal(res.status, 200);
  const ids = res.body.data.eligible_partners.map((p) => p.id);
  assert.ok(ids.includes(userB), 'Bob hat Health-Zugriff und ist kein Kind - muss auftauchen');
  assert.ok(!ids.includes(userA), 'die aufrufende Person selbst darf nicht in ihrer eigenen Liste stehen');
  assert.ok(!ids.includes(userChild), 'ein Kind darf nicht als Partner-Ziel angeboten werden');
  assert.ok(!ids.includes(userNoHealth), 'wer keinen Health-Zugriff hat, bekaeme die Meldung nie und darf nicht auftauchen');
  const bobEntry = res.body.data.eligible_partners.find((p) => p.id === userB);
  assert.equal(bobEntry.display_name, 'Bob');
});

test('Cycle-Settings: notify_partner_user_id lehnt ein Kind ab (400)', async () => {
  asA();
  const res = await call('PUT', '/cycle/settings', wholeSettings({ notify_partner_user_id: userChild }));
  assert.equal(res.status, 400);
});

test('Cycle-Settings: notify_partner_user_id lehnt ein Haushaltsmitglied ohne Health-Zugriff ab (400)', async () => {
  asA();
  const res = await call('PUT', '/cycle/settings', wholeSettings({ notify_partner_user_id: userNoHealth }));
  assert.equal(res.status, 400);
});

test('Cycle: Bulk-Sichtbarkeit flippt eigene Einträge, fremde bleiben unberührt (#550)', async () => {
  asA();
  const foreign = await call('POST', '/cycle/periods', { start_date: '2026-09-01', note: 'bulk-foreign-A' });

  asB();
  const p = await call('POST', '/cycle/periods', { start_date: '2026-09-02', note: 'bulk-B-period' });
  const l = await call('POST', '/cycle/logs', wholeDay({ log_date: '2026-09-02', flow: 'light' }));
  assert.equal(p.body.data.visibility, 'private');
  assert.equal(l.body.data.visibility, 'private');

  const bulk = await call('PATCH', '/cycle/visibility', { visibility: 'family' });
  assert.equal(bulk.status, 200);
  assert.ok(bulk.body.data.periods >= 1);
  assert.ok(bulk.body.data.logs >= 1);

  const periods = await call('GET', '/cycle/periods');
  assert.equal(periods.body.data.find((x) => x.id === p.body.data.id).visibility, 'family');
  const logs = await call('GET', '/cycle/logs');
  assert.equal(logs.body.data.find((x) => x.id === l.body.data.id).visibility, 'family');

  // Bulk ist strikt eigen-scoped: Alices Periode bleibt privat.
  asA();
  const aPeriods = await call('GET', '/cycle/periods');
  assert.equal(aPeriods.body.data.find((x) => x.id === foreign.body.data.id).visibility, 'private');

  // Ungültiger Wert wird abgelehnt.
  const badVal = await call('PATCH', '/cycle/visibility', { visibility: 'public' });
  assert.equal(badVal.status, 400);
});

test('Export cycle: CSV mit Perioden- und Zykluslänge', async () => {
  asA();
  await call('POST', '/cycle/periods', { start_date: '2026-01-05', end_date: '2026-01-09', note: 'exp-cyc-1' });
  await call('POST', '/cycle/periods', { start_date: '2026-02-02', end_date: '2026-02-06', note: 'exp-cyc-2' });
  const res = await callCsv('/export/cycle');
  assert.equal(res.status, 200);
  assert.match(res.contentType, /text\/csv/);
  assert.ok(res.text.includes('"start_date","end_date","period_length_days","cycle_length_days"'));
  assert.ok(res.text.includes('exp-cyc-1'));
  assert.ok(res.text.includes('"28"')); // Abstand 05.01 → 02.02
});

// ========================================================
// ZYKLUS: Perioden-Historie-Import
// ========================================================

test('Cycle-Import: ohne csv-Feld -> 400', async () => {
  asA();
  const res = await call('POST', '/cycle/import', {});
  assert.equal(res.status, 400);
});

test('Cycle-Import: CSV mit Kopfzeile importiert alle gültigen Zeilen', async () => {
  asA();
  const csv = 'start_date,end_date\n2027-01-01,2027-01-05\n2027-02-01,2027-02-06\n';
  const res = await call('POST', '/cycle/import', { csv });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.imported, 2);
  assert.equal(res.body.data.skipped, 0);
  assert.deepEqual(res.body.data.errors, []);

  const list = await call('GET', '/cycle/periods?from=2027-01-01&to=2027-02-01');
  assert.ok(list.body.data.some((p) => p.start_date === '2027-01-01' && p.end_date === '2027-01-05'));
  assert.ok(list.body.data.some((p) => p.start_date === '2027-02-01' && p.end_date === '2027-02-06'));
});

test('Cycle-Import: eine Zeile mit vorhandenem start_date wird übersprungen (gezählt, kein Fehler)', async () => {
  asA();
  const csv = 'start_date,end_date\n2027-01-01,2027-01-04\n2027-03-01,2027-03-05\n';
  const res = await call('POST', '/cycle/import', { csv });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.imported, 1);
  assert.equal(res.body.data.skipped, 1);

  // Die vorhandene Periode (aus dem Test darüber) behält ihr eigenes end_date -
  // ein Duplikat wird übersprungen, nicht überschrieben.
  const list = await call('GET', '/cycle/periods?from=2027-01-01&to=2027-01-02');
  assert.equal(list.body.data.find((p) => p.start_date === '2027-01-01').end_date, '2027-01-05');
});

test('Cycle-Import: Semikolon-Trennzeichen und DD.MM.YYYY (deutscher Excel-Export), ohne Kopfzeile', async () => {
  asA();
  const csv = '01.04.2027;05.04.2027\n15.04.2027;';
  const res = await call('POST', '/cycle/import', { csv });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.imported, 2);

  const list = await call('GET', '/cycle/periods?from=2027-04-01&to=2027-04-30');
  assert.ok(list.body.data.some((p) => p.start_date === '2027-04-01' && p.end_date === '2027-04-05'));
  assert.ok(list.body.data.some((p) => p.start_date === '2027-04-15' && p.end_date === null));
});

test('Cycle-Import: eine ungültige Zeile verwirft den gesamten Import (Transaktion, nichts wird eingefügt)', async () => {
  asA();
  const before = await call('GET', '/cycle/periods');
  const beforeCount = before.body.data.length;

  const csv = 'start_date,end_date\n2027-05-01,2027-05-05\n2027-06-99,\n';
  const res = await call('POST', '/cycle/import', { csv });
  assert.equal(res.status, 400);
  assert.ok(Array.isArray(res.body.errors));
  assert.equal(res.body.errors.length, 1);
  assert.match(res.body.errors[0], /Row 2/);

  const after = await call('GET', '/cycle/periods');
  assert.equal(after.body.data.length, beforeCount, 'nichts darf eingefügt worden sein');
});

test('Cycle-Import: end_date vor start_date ist ein Zeilenfehler (400, nichts eingefügt)', async () => {
  asA();
  const before = await call('GET', '/cycle/periods');
  const csv = 'start_date,end_date\n2033-01-10,2033-01-01\n';
  const res = await call('POST', '/cycle/import', { csv });
  assert.equal(res.status, 400);
  assert.match(res.body.errors[0], /end_date must not be before start_date/);
  const after = await call('GET', '/cycle/periods');
  assert.equal(after.body.data.length, before.body.data.length);
});

test('Cycle-Import: Fehlerliste ist auf die ersten 10 Zeilen begrenzt', async () => {
  asA();
  const rows = Array.from({ length: 15 }, () => '2034-99-99,').join('\n');
  const csv = `start_date,end_date\n${rows}`;
  const res = await call('POST', '/cycle/import', { csv });
  assert.equal(res.status, 400);
  assert.equal(res.body.errors.length, 10);
});

test('Cycle-Import: mehr als 500 Datenzeilen werden abgelehnt (400)', async () => {
  asA();
  const rows = Array.from({ length: 501 }, () => '2030-01-01,').join('\n');
  const csv = `start_date,end_date\n${rows}`;
  const res = await call('POST', '/cycle/import', { csv });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /500/);
});

test('Cycle-Import: CSV über 100 KB wird abgelehnt (400)', async () => {
  asA();
  const csv = 'start_date,end_date\n' + '2030-02-01,2030-02-05\n'.repeat(6000);
  const res = await call('POST', '/cycle/import', { csv });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /102400 bytes/);
});

test('Cycle-Import: übernimmt die eigene default_visibility aus den Cycle-Settings', async () => {
  asA();
  await call('PUT', '/cycle/settings', wholeSettings({ default_visibility: 'family' }));
  const csv = 'start_date,end_date\n2031-01-01,2031-01-05\n';
  const res = await call('POST', '/cycle/import', { csv });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.imported, 1);

  const list = await call('GET', '/cycle/periods?from=2031-01-01&to=2031-01-02');
  assert.equal(list.body.data.find((p) => p.start_date === '2031-01-01').visibility, 'family');

  await call('PUT', '/cycle/settings', wholeSettings({ default_visibility: 'private' }));
});

test('Cycle-Import: importierte Perioden bleiben scoped wie jede andere - Bob sieht Alices Import nicht', async () => {
  asA();
  const csv = 'start_date,end_date\n2032-01-01,2032-01-05\n';
  await call('POST', '/cycle/import', { csv });

  asB();
  const list = await call('GET', '/cycle/periods?from=2032-01-01&to=2032-01-02');
  assert.equal(list.body.data.length, 0);
});

// ========================================================
// ZYKLUS v2: Zervixschleim/Tests/Intimacy, Mehrfach-Gefühle (Migrationen 210-211)
// ========================================================

test('Cycle-Log: neue Skalarfelder + feelings im Round-Trip', async () => {
  asA();
  const created = await call('POST', '/cycle/logs', wholeDay({
    log_date: '2030-01-01', flow: 'light',
    cervix_mucus: 'eggwhite', lh_test: 'positive', pregnancy_test: 'negative',
    intimacy: 'protected', feelings: ['good', 'irritable'],
  }));
  assert.equal(created.status, 201);
  assert.equal(created.body.data.cervix_mucus, 'eggwhite');
  assert.equal(created.body.data.lh_test, 'positive');
  assert.equal(created.body.data.pregnancy_test, 'negative');
  assert.equal(created.body.data.intimacy, 'protected');
  assert.deepEqual(created.body.data.feelings, ['good', 'irritable']);
  // Die mood-Spalte wird seit Migration 211 nie mehr beschrieben, auch nicht,
  // wenn nur `feelings` gesendet wird.
  assert.equal(created.body.data.mood, null);

  const list = await call('GET', '/cycle/logs?from=2030-01-01&to=2030-01-01');
  const row = list.body.data.find((l) => l.log_date === '2030-01-01');
  assert.deepEqual(row.feelings, ['good', 'irritable']);
  assert.equal(row.cervix_mucus, 'eggwhite');
  assert.equal(row.intimacy, 'protected');
});

test('Cycle-Log: ungültige Werte für die neuen Enum-Felder werden je einzeln abgelehnt (400)', async () => {
  asA();
  const cases = [
    { cervix_mucus: 'slippery' },
    { lh_test: 'maybe' },
    { pregnancy_test: 'unsure' },
    { intimacy: 'yes' },
  ];
  for (const extra of cases) {
    const res = await call('POST', '/cycle/logs', wholeDay({ log_date: '2030-01-02', ...extra }));
    assert.equal(res.status, 400, JSON.stringify(extra));
  }
});

test('Cycle-Log: unbekannter feelings-Schlüssel wird abgelehnt (400)', async () => {
  asA();
  const res = await call('POST', '/cycle/logs', wholeDay({ log_date: '2030-01-03', feelings: ['ecstatic'] }));
  assert.equal(res.status, 400);
});

test('Cycle-Log: legacy mood ohne feelings wird zu feelings:[mood], mood-Spalte bleibt NULL', async () => {
  asA();
  const res = await call('POST', '/cycle/logs', wholeDay({ log_date: '2030-01-04', mood: 'sensitive' }));
  assert.equal(res.status, 201);
  assert.deepEqual(res.body.data.feelings, ['sensitive']);
  assert.equal(res.body.data.mood, null);
});

test('Cycle-Log: ungültiger legacy mood-Wert wird abgelehnt wie ein ungültiges feelings-Element', async () => {
  asA();
  const res = await call('POST', '/cycle/logs', wholeDay({ log_date: '2030-01-05', mood: 'furious' }));
  assert.equal(res.status, 400);
});

// Der Upsert setzt `mood = NULL` nur dann aktiv, wenn der Request `feelings`
// oder das legacy `mood`-Feld tatsaechlich als Schluessel enthaelt - er will
// dann diesen Wert ersetzen. Ein Save, der keinen der beiden Schluessel
// mitschickt (z. B. nur `flow` aendert), darf einen schon vor Migration 211
// (oder direkt in der DB) eingefrorenen Legacy-Wert nicht zerstoeren, sonst
// vernichtet JEDE unbeteiligte Aenderung an einem solchen Tag dauerhaft einen
// echten Freitext-Mood.
test('Cycle-Log: ein eingefrorener Legacy-mood-Wert wird genullt, wenn feelings/mood explizit mitgeschickt werden', async () => {
  asA();
  const created = await call('POST', '/cycle/logs', wholeDay({ log_date: '2030-01-06', flow: 'light' }));
  assert.equal(created.status, 201);
  const id = created.body.data.id;

  // Legacy-Zustand simulieren: `mood` direkt setzen, wie es eine Zeile von vor
  // Migration 211 (oder ein alter Client) getragen haette - die API selbst
  // schreibt `mood` nie mehr.
  db.prepare('UPDATE cycle_day_logs SET mood = ? WHERE id = ?').run('sad', id);
  assert.equal(db.prepare('SELECT mood FROM cycle_day_logs WHERE id = ?').get(id).mood, 'sad');

  // Erneutes Speichern desselben Tages MIT `feelings` im Body (auch ein
  // leeres Array zaehlt, siehe normalizeFeelings()) - muss die Spalte jetzt
  // aktiv leeren.
  const updated = await call('POST', '/cycle/logs', wholeDay({ log_date: '2030-01-06', flow: 'heavy', feelings: [] }));
  assert.equal(updated.status, 201);
  assert.equal(updated.body.data.id, id);
  assert.equal(updated.body.data.mood, null);
  assert.equal(db.prepare('SELECT mood FROM cycle_day_logs WHERE id = ?').get(id).mood, null);
});

test('Cycle-Log: ein eingefrorener Legacy-mood-Wert bleibt erhalten, wenn ein Save weder feelings noch mood mitschickt', async () => {
  asA();
  // Zuerst eine echte Gefuehls-Zeile anlegen (statt eines Tages ohne jede
  // Gefuehls-Angabe) - sonst waere "feelings bleibt leer" weiter unten trivial
  // wahr und ein Bug, der bestehende Gefuehle bei jedem Save loescht, wuerde
  // gar nicht auffallen.
  const created = await call('POST', '/cycle/logs', wholeDay({ log_date: '2030-01-07', flow: 'light', feelings: ['good'] }));
  assert.equal(created.status, 201);
  const id = created.body.data.id;
  assert.deepEqual(created.body.data.feelings, ['good']);

  // Gleicher Legacy-Zustand wie oben.
  db.prepare('UPDATE cycle_day_logs SET mood = ? WHERE id = ?').run('melancholic', id);
  assert.equal(db.prepare('SELECT mood FROM cycle_day_logs WHERE id = ?').get(id).mood, 'melancholic');

  // Erneutes Speichern desselben Tages OHNE `feelings`/`mood` im Body - nur
  // unbeteiligte Felder (flow, note, basal_temp) aendern sich. Der Altwert
  // muss unangetastet bleiben.
  const updated = await call('POST', '/cycle/logs', wholeDay({
    log_date: '2030-01-07', flow: 'heavy', note: 'nur eine Notiz', basal_temp: 36.6, basal_temp_unit: 'c',
  }));
  assert.equal(updated.status, 201);
  assert.equal(updated.body.data.id, id);
  assert.equal(updated.body.data.flow, 'heavy');
  assert.equal(updated.body.data.mood, 'melancholic');
  assert.equal(db.prepare('SELECT mood FROM cycle_day_logs WHERE id = ?').get(id).mood, 'melancholic');
  // Auch die zuvor gesetzte Gefuehls-Zeile muss ein Save ohne `feelings`/`mood`
  // unangetastet lassen - nicht nur "leer bleibt leer".
  assert.deepEqual(updated.body.data.feelings, ['good']);
});

test('Cycle-Log: intimacy ist hart privat - Eigentümer sieht es, family-Mitglied nicht', async () => {
  asA();
  const created = await call('POST', '/cycle/logs', wholeDay({
    log_date: '2030-01-06', flow: 'medium', intimacy: 'unprotected', visibility: 'family',
  }));
  assert.equal(created.body.data.intimacy, 'unprotected');

  asB();
  const asBob = await call('GET', `/cycle/logs?user_id=${userA}&from=2030-01-06&to=2030-01-06`);
  const bobRow = asBob.body.data.find((l) => l.log_date === '2030-01-06');
  assert.ok(bobRow, 'Bob sollte die family-Zeile sehen');
  assert.ok(!('intimacy' in bobRow), 'intimacy darf für Bob nicht einmal als Schlüssel auftauchen');

  asA();
  const asAlice = await call('GET', '/cycle/logs?from=2030-01-06&to=2030-01-06');
  assert.equal(asAlice.body.data.find((l) => l.log_date === '2030-01-06').intimacy, 'unprotected');
});

test('Cycle: Bulk-Sichtbarkeit auf family lässt intimacy trotzdem verborgen', async () => {
  asA();
  await call('POST', '/cycle/logs', wholeDay({ log_date: '2030-01-07', intimacy: 'solo', visibility: 'private' }));
  const bulk = await call('PATCH', '/cycle/visibility', { visibility: 'family' });
  assert.equal(bulk.status, 200);

  asB();
  const asBob = await call('GET', `/cycle/logs?user_id=${userA}&from=2030-01-07&to=2030-01-07`);
  const bobRow = asBob.body.data.find((l) => l.log_date === '2030-01-07');
  assert.ok(bobRow, 'nach dem Bulk-Umschalten sollte Bob die jetzt family-sichtbare Zeile sehen');
  assert.ok(!('intimacy' in bobRow));
});

// Owner-only wie intimacy: cervix_mucus, lh_test und pregnancy_test sind
// ebenfalls hart privat, unabhängig von der Zeilen-Sichtbarkeit - dieselbe
// Erwartung, drei Felder, je ein eigener Test.
test('Cycle-Log: cervix_mucus ist hart privat - Eigentümer sieht es, family-Mitglied nicht', async () => {
  asA();
  const created = await call('POST', '/cycle/logs', wholeDay({
    log_date: '2030-01-08', flow: 'medium', cervix_mucus: 'eggwhite', visibility: 'family',
  }));
  assert.equal(created.body.data.cervix_mucus, 'eggwhite');

  asB();
  const asBob = await call('GET', `/cycle/logs?user_id=${userA}&from=2030-01-08&to=2030-01-08`);
  const bobRow = asBob.body.data.find((l) => l.log_date === '2030-01-08');
  assert.ok(bobRow, 'Bob sollte die family-Zeile sehen');
  assert.ok(!('cervix_mucus' in bobRow), 'cervix_mucus darf für Bob nicht einmal als Schlüssel auftauchen');

  asA();
  const asAlice = await call('GET', '/cycle/logs?from=2030-01-08&to=2030-01-08');
  assert.equal(asAlice.body.data.find((l) => l.log_date === '2030-01-08').cervix_mucus, 'eggwhite');
});

test('Cycle-Log: lh_test ist hart privat - Eigentümer sieht es, family-Mitglied nicht', async () => {
  asA();
  const created = await call('POST', '/cycle/logs', wholeDay({
    log_date: '2030-01-09', flow: 'medium', lh_test: 'positive', visibility: 'family',
  }));
  assert.equal(created.body.data.lh_test, 'positive');

  asB();
  const asBob = await call('GET', `/cycle/logs?user_id=${userA}&from=2030-01-09&to=2030-01-09`);
  const bobRow = asBob.body.data.find((l) => l.log_date === '2030-01-09');
  assert.ok(bobRow, 'Bob sollte die family-Zeile sehen');
  assert.ok(!('lh_test' in bobRow), 'lh_test darf für Bob nicht einmal als Schlüssel auftauchen');

  asA();
  const asAlice = await call('GET', '/cycle/logs?from=2030-01-09&to=2030-01-09');
  assert.equal(asAlice.body.data.find((l) => l.log_date === '2030-01-09').lh_test, 'positive');
});

test('Cycle-Log: pregnancy_test ist hart privat - Eigentümer sieht es, family-Mitglied nicht', async () => {
  asA();
  const created = await call('POST', '/cycle/logs', wholeDay({
    log_date: '2030-01-10', flow: 'medium', pregnancy_test: 'negative', visibility: 'family',
  }));
  assert.equal(created.body.data.pregnancy_test, 'negative');

  asB();
  const asBob = await call('GET', `/cycle/logs?user_id=${userA}&from=2030-01-10&to=2030-01-10`);
  const bobRow = asBob.body.data.find((l) => l.log_date === '2030-01-10');
  assert.ok(bobRow, 'Bob sollte die family-Zeile sehen');
  assert.ok(!('pregnancy_test' in bobRow), 'pregnancy_test darf für Bob nicht einmal als Schlüssel auftauchen');

  asA();
  const asAlice = await call('GET', '/cycle/logs?from=2030-01-10&to=2030-01-10');
  assert.equal(asAlice.body.data.find((l) => l.log_date === '2030-01-10').pregnancy_test, 'negative');
});

test('Cycle: Bulk-Sichtbarkeit auf family lässt cervix_mucus/lh_test/pregnancy_test trotzdem verborgen', async () => {
  asA();
  await call('POST', '/cycle/logs', wholeDay({
    log_date: '2030-01-11', cervix_mucus: 'watery', lh_test: 'negative', pregnancy_test: 'negative', visibility: 'private',
  }));
  const bulk = await call('PATCH', '/cycle/visibility', { visibility: 'family' });
  assert.equal(bulk.status, 200);

  asB();
  const asBob = await call('GET', `/cycle/logs?user_id=${userA}&from=2030-01-11&to=2030-01-11`);
  const bobRow = asBob.body.data.find((l) => l.log_date === '2030-01-11');
  assert.ok(bobRow, 'nach dem Bulk-Umschalten sollte Bob die jetzt family-sichtbare Zeile sehen');
  assert.ok(!('cervix_mucus' in bobRow));
  assert.ok(!('lh_test' in bobRow));
  assert.ok(!('pregnancy_test' in bobRow));
});

// ========================================================
// Ungültige IDs, Filter, partielle Updates, Edge-Validierung (Härtung)
// ========================================================

test('Invalid-ID: nicht-numerische IDs liefern 400 auf allen :id-Routen', async () => {
  asA();
  const cases = [
    ['PATCH', '/vitals/abc'], ['DELETE', '/vitals/abc'],
    ['PATCH', '/medications/abc'], ['DELETE', '/medications/abc'],
    ['GET', '/medications/abc/schedules'], ['POST', '/medications/abc/schedules'],
    ['PATCH', '/schedules/abc'], ['DELETE', '/schedules/abc'],
    ['GET', '/medications/abc/logs'], ['POST', '/medications/abc/logs'],
    ['POST', '/logs/abc/take'], ['POST', '/logs/abc/skip'],
    ['GET', '/labs/abc'], ['PATCH', '/labs/abc'], ['DELETE', '/labs/abc'],
    ['POST', '/labs/abc/results'], ['DELETE', '/results/abc'],
    ['PATCH', '/activities/abc'], ['DELETE', '/activities/abc'],
    ['PATCH', '/cycle/periods/abc'], ['DELETE', '/cycle/periods/abc'],
    ['DELETE', '/cycle/logs/abc'],
  ];
  for (const [m, p] of cases) {
    const body = (m === 'GET' || m === 'DELETE') ? undefined : {};
    const r = await call(m, p, body);
    assert.equal(r.status, 400, `${m} ${p} sollte 400 liefern`);
  }
});

test('Vitals: GET from/to grenzt auf Zeitfenster ein', async () => {
  asA();
  await call('POST', '/vitals', { type: 'weight', value_num: 60, measured_at: '2027-07-01T08:00', note: 'flt-in-v' });
  await call('POST', '/vitals', { type: 'weight', value_num: 61, measured_at: '2027-07-20T08:00', note: 'flt-out-v' });
  const r = await call('GET', '/vitals?type=weight&from=2027-07-01T00:00&to=2027-07-10T00:00');
  const notes = r.body.data.map((x) => x.note);
  assert.ok(notes.includes('flt-in-v'));
  assert.ok(!notes.includes('flt-out-v'));
});

test('Medications: PATCH aktualisiert alle Kopf-Felder + Bool-Flags', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'PatchMed', stock_qty: 10 });
  const id = med.body.data.id;
  const r = await call('PATCH', `/medications/${id}`, {
    name: 'PatchMed2', dosage_text: '500mg', form: 'capsule', stock_qty: 42, stock_unit: 'Stk',
    refill_threshold: 7, note: 'Notiz', visibility: 'family', active: false, prn: true,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.name, 'PatchMed2');
  assert.equal(r.body.data.form, 'capsule');
  assert.equal(r.body.data.stock_qty, 42);
  assert.equal(r.body.data.active, 0);
  assert.equal(r.body.data.prn, 1);
  assert.equal(r.body.data.visibility, 'family');
});

test('Medications: PATCH mit nicht-boolescher active → 400', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'BoolMed' });
  const r = await call('PATCH', `/medications/${med.body.data.id}`, { active: 'vielleicht' });
  assert.equal(r.status, 400);
});

test('Schedules: PATCH aktualisiert alle Felder inkl. days_mask (Zahl und null)', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'SchedMed' });
  const medId = med.body.data.id;
  const sched = await call('POST', `/medications/${medId}/schedules`, { time_of_day: '07:00', dose_qty: 1 });
  const sid = sched.body.data.id;
  const full = await call('PATCH', `/schedules/${sid}`, {
    time_of_day: '20:00', dose_qty: 2, start_date: '2026-06-01', end_date: '2026-12-31', active: false, days_mask: 31,
  });
  assert.equal(full.status, 200);
  assert.equal(full.body.data.time_of_day, '20:00');
  assert.equal(full.body.data.dose_qty, 2);
  assert.equal(full.body.data.days_mask, 31);
  assert.equal(full.body.data.active, 0);
  const cleared = await call('PATCH', `/schedules/${sid}`, { days_mask: null });
  assert.equal(cleared.body.data.days_mask, null);
});

test('Schedules: PATCH mit leerem time_of_day → 400', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'SchedMed2' });
  const sched = await call('POST', `/medications/${med.body.data.id}/schedules`, { time_of_day: '07:00' });
  const r = await call('PATCH', `/schedules/${sched.body.data.id}`, { time_of_day: '' });
  assert.equal(r.status, 400);
});

test('Logs: POST mit gültiger schedule_id verknüpft, fremde schedule_id → 400', async () => {
  asA();
  const medA = await call('POST', '/medications', { name: 'LogMedA' });
  const medAId = medA.body.data.id;
  const schedA = await call('POST', `/medications/${medAId}/schedules`, { time_of_day: '08:00' });
  const ok = await call('POST', `/medications/${medAId}/logs`, { scheduled_at: '2026-06-10T08:00', schedule_id: schedA.body.data.id, status: 'taken', taken_at: '2026-06-10T08:03' });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.schedule_id, schedA.body.data.id);
  assert.equal(ok.body.data.status, 'taken');

  const medB = await call('POST', '/medications', { name: 'LogMedB' });
  const schedB = await call('POST', `/medications/${medB.body.data.id}/schedules`, { time_of_day: '09:00' });
  const bad = await call('POST', `/medications/${medAId}/logs`, { status: 'pending', scheduled_at: '2026-06-11T08:00', schedule_id: schedB.body.data.id });
  assert.equal(bad.status, 400, 'schedule_id fremder Medikamente wird abgelehnt');
});

test('Logs: GET from/to-Filter + take mit ungültigem taken_at → 400', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'FilterLogMed' });
  const medId = med.body.data.id;
  await call('POST', `/medications/${medId}/logs`, { status: 'pending', scheduled_at: '2026-08-01T08:00', note: 'log-in' });
  const out = await call('POST', `/medications/${medId}/logs`, { status: 'pending', scheduled_at: '2026-08-20T08:00', note: 'log-out' });
  const list = await call('GET', `/medications/${medId}/logs?from=2026-08-01T00:00&to=2026-08-05T00:00`);
  const notes = list.body.data.map((x) => x.note);
  assert.ok(notes.includes('log-in') && !notes.includes('log-out'));

  const bad = await call('POST', `/logs/${out.body.data.id}/take`, { taken_at: 'kein-datum' });
  assert.equal(bad.status, 400);
});

test('Labs: GET :id für Unbekanntes → 404; POST mit ungültigem Analyt → 400', async () => {
  asA();
  const notFound = await call('GET', '/labs/999999');
  assert.equal(notFound.status, 404);
  const bad = await call('POST', '/labs', { report_date: '2026-06-01', results: [{ analyte: '', value_num: 1 }] });
  assert.equal(bad.status, 400);
});

test('Labs: PATCH aktualisiert Kopf-Felder', async () => {
  asA();
  const lab = await call('POST', '/labs', { report_date: '2026-06-01', lab_name: 'Alt' });
  const id = lab.body.data.id;
  const r = await call('PATCH', `/labs/${id}`, { report_date: '2026-06-02', lab_name: 'Neu', note: 'Kommentar', visibility: 'family' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.lab_name, 'Neu');
  assert.equal(r.body.data.report_date, '2026-06-02');
  assert.equal(r.body.data.visibility, 'family');
});

test('Labs: from/to-Filter auf GET /labs', async () => {
  asA();
  await call('POST', '/labs', { report_date: '2026-09-05', lab_name: 'lab-in-range' });
  await call('POST', '/labs', { report_date: '2026-09-25', lab_name: 'lab-out-range' });
  const r = await call('GET', '/labs?from=2026-09-01&to=2026-09-10');
  const names = r.body.data.map((x) => x.lab_name);
  assert.ok(names.includes('lab-in-range') && !names.includes('lab-out-range'));
});

test('Activities: PATCH aller Felder + type/from/to-Filter', async () => {
  asA();
  const a = await call('POST', '/activities', { type: 'run', duration_min: 30, performed_at: '2026-10-01T18:00' });
  const id = a.body.data.id;
  const patched = await call('PATCH', `/activities/${id}`, {
    type: 'bike', distance_km: 12, intensity: 'high', calories: 400, performed_at: '2026-10-02T18:00', note: 'Tour', visibility: 'family',
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.data.type, 'bike');
  assert.equal(patched.body.data.distance_km, 12);
  assert.equal(patched.body.data.calories, 400);
  assert.equal(patched.body.data.visibility, 'family');

  await call('POST', '/activities', { type: 'swim', duration_min: 20, performed_at: '2026-10-20T09:00', note: 'act-out' });
  const filtered = await call('GET', '/activities?type=bike&from=2026-10-01T00:00&to=2026-10-10T00:00');
  assert.ok(filtered.body.data.every((x) => x.type === 'bike'));
  assert.ok(filtered.body.data.some((x) => x.id === id));
});

test('Export activities: text/csv-Header mit eigener Zeile', async () => {
  asA();
  await call('POST', '/activities', { type: 'yoga', duration_min: 45, performed_at: '2026-11-01T07:00', note: 'exp-act-marker' });
  const res = await callCsv('/export/activities');
  assert.equal(res.status, 200);
  assert.match(res.contentType, /text\/csv/);
  assert.match(res.disposition, /attachment; filename="health-activities/);
  assert.ok(res.text.includes('exp-act-marker'));
});

test('Export: from/to-Zeitraum + Personen-Filter über alle CSV-Endpunkte', async () => {
  asA();
  const labsRange = await callCsv('/export/labs?from=2026-09-01&to=2026-09-10');
  assert.equal(labsRange.status, 200);
  assert.match(labsRange.disposition, /health-labs-2026-09-01_2026-09-10/);
  const medsRange = await callCsv('/export/meds-logs?from=2026-08-01&to=2026-08-05');
  assert.equal(medsRange.status, 200);
  const cycleRange = await callCsv('/export/cycle?from=2026-01-01&to=2026-12-31');
  assert.equal(cycleRange.status, 200);
  // Personen-Filter (user_id) auf Export: Bob sieht nur family-Vitals von Alice.
  asB();
  const vitalsPerson = await callCsv(`/export/vitals?user_id=${userA}`);
  assert.equal(vitalsPerson.status, 200);
});

test('Export: eine Bedarfsdosis steht im Auszug ihres Zeitraums (#700)', async () => {
  // Der Auszug ist der Ort, an dem das Fehlen am teuersten ist: er wird
  // ausgedruckt und einer Ärztin hingelegt. Ohne Zeitplan ist `scheduled_at`
  // NULL, und der Zeitraumfilter warf die Zeile damit lautlos heraus.
  asA();
  const med = await call('POST', '/medications', { name: 'exp-prn-marker', prn: true });
  await call('POST', `/medications/${med.body.data.id}/logs`, {
    status: 'taken', taken_at: '2026-08-03T21:15',
  });

  const inRange = await callCsv('/export/meds-logs?from=2026-08-01&to=2026-08-05');
  assert.equal(inRange.status, 200);
  assert.ok(inRange.text.includes('exp-prn-marker'), 'Bedarfsdosis fehlt im Auszug');

  const outOfRange = await callCsv('/export/meds-logs?from=2026-08-06&to=2026-08-10');
  assert.ok(!outOfRange.text.includes('exp-prn-marker'), 'Bedarfsdosis steht im falschen Zeitraum');
});

test('Cycle: Perioden from/to-Filter + Log löschen', async () => {
  asA();
  await call('POST', '/cycle/periods', { start_date: '2028-03-01', note: 'per-in' });
  await call('POST', '/cycle/periods', { start_date: '2028-04-15', note: 'per-out' });
  const filtered = await call('GET', '/cycle/periods?from=2028-03-01&to=2028-03-31');
  const notes = filtered.body.data.map((x) => x.note);
  assert.ok(notes.includes('per-in') && !notes.includes('per-out'));

  const logged = await call('POST', '/cycle/logs', wholeDay({ log_date: '2028-03-05', flow: 'light' }));
  const logsFiltered = await call('GET', '/cycle/logs?from=2028-03-01&to=2028-03-31');
  assert.ok(logsFiltered.body.data.some((l) => l.id === logged.body.data.id));
  const del = await call('DELETE', `/cycle/logs/${logged.body.data.id}`);
  assert.equal(del.status, 204);
});

test('Cycle-Log: zu lange Symptomliste → 400', async () => {
  asA();
  // Deckel liegt seit Phase 2 auf der ANZAHL (MAX_SYMPTOMS_COUNT = 40), nicht
  // mehr auf der Zeichenlänge einer Komma-Zeile - 41 eindeutige Einträge
  // reißen die Grenze, 40 selbst nicht.
  const many = Array.from({ length: 41 }, (_, i) => `symptomlongtoken${i}`);
  const r = await call('POST', '/cycle/logs', wholeDay({ log_date: '2028-05-01', symptoms: many }));
  assert.equal(r.status, 400);
});

test('Cycle-Log: Symptom-Intensität wird gespeichert, gelesen und über PATCH-artigen Re-POST ersetzt', async () => {
  asA();
  const created = await call('POST', '/cycle/logs', wholeDay({
    log_date: '2028-05-02',
    symptoms: [{ key: 'headache', intensity: 3 }, { key: 'nausea' }],
  }));
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.data.symptoms, [{ key: 'headache', intensity: 3 }, { key: 'nausea', intensity: null }]);

  const list = await call('GET', '/cycle/logs?from=2028-05-02&to=2028-05-02');
  const row = list.body.data.find((l) => l.log_date === '2028-05-02');
  assert.deepEqual(row.symptoms, [{ key: 'headache', intensity: 3 }, { key: 'nausea', intensity: null }]);
});

test('Cycle-Log: Basaltemperatur wird gespeichert, gelesen und mit null gelöscht', async () => {
  asA();
  const created = await call('POST', '/cycle/logs', wholeDay({ log_date: '2028-05-03', basal_temp: 36.42, basal_temp_unit: 'c' }));
  assert.equal(created.status, 201);
  assert.equal(created.body.data.basal_temp, 36.42);
  assert.equal(created.body.data.basal_temp_unit, 'c');

  const list = await call('GET', '/cycle/logs?from=2028-05-03&to=2028-05-03');
  const row = list.body.data.find((l) => l.log_date === '2028-05-03');
  assert.equal(row.basal_temp, 36.42);
  assert.equal(row.basal_temp_unit, 'c');

  // Voller Ersatz wie bei allen anderen Feldern dieser Route: `null` loescht
  // (weglassen ist seit #2810 ein 400, test:validate-health).
  const cleared = await call('POST', '/cycle/logs', wholeDay({ log_date: '2028-05-03', flow: 'light' }));
  assert.equal(cleared.body.data.basal_temp, null);
  assert.equal(cleared.body.data.basal_temp_unit, null);
});

test('Cycle-Log: Basaltemperatur ohne Einheit, mit unbekannter Einheit oder außerhalb des Plausibilitätsbereichs → 400', async () => {
  asA();
  const noUnit = await call('POST', '/cycle/logs', wholeDay({ log_date: '2028-05-04', basal_temp: 36.5 }));
  assert.equal(noUnit.status, 400);

  const badUnit = await call('POST', '/cycle/logs', wholeDay({ log_date: '2028-05-04', basal_temp: 36.5, basal_temp_unit: 'k' }));
  assert.equal(badUnit.status, 400);

  const tooLowC = await call('POST', '/cycle/logs', wholeDay({ log_date: '2028-05-04', basal_temp: 10, basal_temp_unit: 'c' }));
  assert.equal(tooLowC.status, 400);

  const tooHighF = await call('POST', '/cycle/logs', wholeDay({ log_date: '2028-05-04', basal_temp: 200, basal_temp_unit: 'f' }));
  assert.equal(tooHighF.status, 400);
});

test('Cycle-Log: Basaltemperatur in Fahrenheit wird unverändert gespeichert (keine serverseitige Umrechnung)', async () => {
  asA();
  const r = await call('POST', '/cycle/logs', wholeDay({ log_date: '2028-05-05', basal_temp: 97.9, basal_temp_unit: 'f' }));
  assert.equal(r.status, 201);
  assert.equal(r.body.data.basal_temp, 97.9);
  assert.equal(r.body.data.basal_temp_unit, 'f');
});

test('Cycle-Periode: PATCH aller Felder + Fremdzugriff-404', async () => {
  asA();
  const p = await call('POST', '/cycle/periods', { start_date: '2028-06-01' });
  const id = p.body.data.id;
  const r = await call('PATCH', `/cycle/periods/${id}`, { start_date: '2028-06-02', end_date: '2028-06-08', note: 'Update', visibility: 'family' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.end_date, '2028-06-08');
  assert.equal(r.body.data.visibility, 'family');
});

test('Cycle-Settings: nicht-boolesche track_fertility/pregnancy_mode → 400', async () => {
  asA();
  const bad1 = await call('PUT', '/cycle/settings', wholeSettings({ track_fertility: 'ja' }));
  assert.equal(bad1.status, 400);
  const bad2 = await call('PUT', '/cycle/settings', wholeSettings({ pregnancy_mode: 'ja' }));
  assert.equal(bad2.status, 400);
});

test('Nicht-Eigentümer: DELETE auf Schedule/Result/Cycle-Period/Cycle-Log → 404', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'OwnMed' });
  const sched = await call('POST', `/medications/${med.body.data.id}/schedules`, { time_of_day: '06:00' });
  const lab = await call('POST', '/labs', { report_date: '2026-07-01', results: [{ analyte: 'X', value_num: 1 }] });
  const resultId = lab.body.data.results[0].id;
  const period = await call('POST', '/cycle/periods', { start_date: '2029-01-01' });
  const log = await call('POST', '/cycle/logs', wholeDay({ log_date: '2029-01-02', flow: 'light' }));

  asB();
  assert.equal((await call('DELETE', `/schedules/${sched.body.data.id}`)).status, 404);
  assert.equal((await call('DELETE', `/results/${resultId}`)).status, 404);
  assert.equal((await call('DELETE', `/cycle/periods/${period.body.data.id}`)).status, 404);
  assert.equal((await call('DELETE', `/cycle/logs/${log.body.data.id}`)).status, 404);
});

test('Logs: take ohne taken_at setzt Zeitstempel automatisch', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'TakeNowMed' });
  const logRow = await call('POST', `/medications/${med.body.data.id}/logs`, { status: 'pending', scheduled_at: '2026-06-15T08:00' });
  const r = await call('POST', `/logs/${logRow.body.data.id}/take`);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.status, 'taken');
  assert.ok(r.body.data.taken_at, 'taken_at automatisch gesetzt');
});

test('Labs: POST /results mit explizitem flag übernimmt diesen', async () => {
  asA();
  const lab = await call('POST', '/labs', { report_date: '2026-07-02' });
  const r = await call('POST', `/labs/${lab.body.data.id}/results`, { analyte: 'TSH', value_num: 2, flag: 'high' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.flag, 'high', 'expliziter Flag überschreibt Ableitung');
});

// ========================================================
// Betreuung: eine Person trägt für eine andere ein (#584)
// ========================================================
// userC ist das Kind, userA die betreuende Person. Die Beziehung wird über die
// Admin-Route gesetzt, nicht per direktem INSERT - so deckt jeder Test hier auch
// den Weg mit ab, über den sie im Betrieb entsteht.

const userC = db.prepare(`INSERT INTO users (username, display_name, password_hash, role, family_role)
  VALUES ('kid', 'Kid', '$2b$12$x', 'member', 'child')`).run().lastInsertRowid;

function asAdmin() { session = { userId: userA, role: 'admin' }; }
function asC() { session = { userId: userC, role: 'member' }; }

test('Betreuung: nur Admins dürfen sie setzen', async () => {
  asA();
  const denied = await call('PUT', `/caregivers/${userC}`, { caregiver_ids: [userA] });
  assert.equal(denied.status, 403);

  asAdmin();
  const ok = await call('PUT', `/caregivers/${userC}`, { caregiver_ids: [userA] });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.data.caregiver_ids, [userA]);
});

test('Betreuung: jede Person erfährt, für wen sie eintragen darf', async () => {
  asA();
  const mine = await call('GET', '/caregivers/me');
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.body.data, [userC]);

  asB();
  const none = await call('GET', '/caregivers/me');
  assert.deepEqual(none.body.data, [], 'ohne Betreuung eine leere Liste, kein Fehler');
});

test('Betreuung: Betreuer trägt einen Vitalwert für die betreute Person ein', async () => {
  asA();
  const res = await call('POST', '/vitals', {
    type: 'temp', value_num: 39.1, unit: '°C', measured_at: '2026-08-01T20:00', user_id: userC,
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.data.user_id, userC, 'der Eintrag gehört dem Kind, nicht dem Elternteil');
});

test('#2375: auch fuer die betreute Person gilt die Einheit der Metrik', async () => {
  asA();
  const res = await call('POST', '/vitals', {
    type: 'weight', value_num: 12, unit: 'furlong', measured_at: '2026-08-01T20:00', user_id: userC,
  });
  assert.deepEqual([res.status, res.body.reason], [400, 'health_vital_unit_invalid']);
});

// Der Kern des Wunsches: ohne Lesezugriff waere der eben eingetragene Wert fuer
// die eintragende Person sofort unsichtbar - Schreiben allein reicht nicht.
test('Betreuung: der eingetragene private Wert bleibt für den Betreuer sichtbar', async () => {
  asA();
  const list = await call('GET', `/vitals?user_id=${userC}`);
  assert.equal(list.status, 200);
  const temps = list.body.data.filter((r) => r.type === 'temp');
  assert.equal(temps.length, 1);
  assert.equal(temps[0].visibility, 'private');
});

test('Betreuung: Unbeteiligte sehen die privaten Werte weiterhin nicht', async () => {
  asB();
  const list = await call('GET', `/vitals?user_id=${userC}`);
  assert.equal(list.status, 200);
  assert.equal(list.body.data.filter((r) => r.type === 'temp').length, 0);
});

test('Betreuung: ohne Beziehung wird das Eintragen für Fremde mit 403 abgelehnt', async () => {
  asB();
  const res = await call('POST', '/vitals', {
    type: 'temp', value_num: 38, unit: '°C', measured_at: '2026-08-01T21:00', user_id: userC,
  });
  assert.equal(res.status, 403);
});

test('Betreuung: Medikamente sind der zweite Alltagsfall aus der Meldung', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'Ibuprofen Saft', user_id: userC });
  assert.equal(med.status, 201);
  assert.equal(med.body.data.user_id, userC);

  // Einnahme protokollieren: haengt am Medikament und erbt dessen Scoping.
  const logRes = await call('POST', `/medications/${med.body.data.id}/logs`, {
    scheduled_at: '2026-08-01T20:00', status: 'taken',
  });
  assert.equal(logRes.status, 201);
});

test('Betreuung: Betreuer darf einen Eintrag der betreuten Person korrigieren und löschen', async () => {
  asA();
  const created = await call('POST', '/vitals', {
    type: 'weight', value_num: 30, unit: 'kg', measured_at: '2026-08-02T08:00', user_id: userC,
  });
  const id = created.body.data.id;

  const patched = await call('PATCH', `/vitals/${id}`, { value_num: 31 });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.data.value_num, 31);

  asB();
  const denied = await call('DELETE', `/vitals/${id}`);
  assert.equal(denied.status, 404, 'ohne Betreuung bleibt der Eintrag unerreichbar');

  asA();
  assert.equal((await call('DELETE', `/vitals/${id}`)).status, 204);
});

// Die eine bewusste Ausnahme: Fuersorge deckt Fieber und Medikamente, nicht das
// Zyklus-Tagebuch. Bricht dieser Test, ist cycle.js versehentlich mit umgestellt
// worden.
test('Betreuung: Zyklusdaten der betreuten Person bleiben verschlossen', async () => {
  asC();
  const own = await call('POST', '/cycle/periods', { start_date: '2026-08-01' });
  assert.equal(own.status, 201);
  assert.equal(own.body.data.visibility, 'private');

  asA();
  const list = await call('GET', `/cycle/periods?user_id=${userC}`);
  assert.equal(list.status, 200);
  assert.equal(list.body.data.length, 0, 'Betreuung öffnet den Zyklus-Tab nicht');
});

test('Betreuung: eine leere Liste entzieht sie wieder', async () => {
  asAdmin();
  const cleared = await call('PUT', `/caregivers/${userC}`, { caregiver_ids: [] });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body.data.caregiver_ids, []);

  asA();
  assert.deepEqual((await call('GET', '/caregivers/me')).body.data, []);
  const res = await call('POST', '/vitals', {
    type: 'temp', value_num: 37, unit: '°C', measured_at: '2026-08-03T08:00', user_id: userC,
  });
  assert.equal(res.status, 403, 'nach dem Entzug ist der Weg sofort zu');
});

// Die Meldung aus #884: angelegt werden konnte beides, weggeraeumt nichts. Ein
// Zeitplan und ein Dosis-Eintrag haben keine eigene `user_id` - sie haengen am
// Medikament und muessen dessen Scoping erben, Betreuung eingeschlossen. Der
// Alltagsfall ist die betreuende Person, die den Plan des Kindes wieder
// loeschen oder dessen Dosis abhaken will.
test('Betreuung: Zeitplan der betreuten Person laesst sich aendern und loeschen (#884)', async () => {
  asAdmin();
  await call('PUT', `/caregivers/${userC}`, { caregiver_ids: [userA] });

  asA();
  const med = await call('POST', '/medications', { name: 'Vitamin D', user_id: userC });
  assert.equal(med.body.data.user_id, userC);

  const sched = await call('POST', `/medications/${med.body.data.id}/schedules`, {
    time_of_day: '07:00', dose_qty: 1,
  });
  assert.equal(sched.status, 201, 'anlegen ging schon vorher');
  const schedId = sched.body.data.id;

  const patched = await call('PATCH', `/schedules/${schedId}`, { dose_qty: 2 });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.data.dose_qty, 2);

  asB();
  assert.equal((await call('DELETE', `/schedules/${schedId}`)).status, 404,
    'ohne Betreuung bleibt der Plan unerreichbar');

  asA();
  assert.equal((await call('DELETE', `/schedules/${schedId}`)).status, 204);
});

// Warum die Meldung „zufaellig" klang: solange der Betreuer die Dosis selbst
// anlegt, laeuft sie ueber das Medikament und geht. Sobald der Scheduler den
// Eintrag vorab erzeugt hat, tippt die Oberflaeche auf /logs/:id/take - und nur
// dieser Weg war zu. Derselbe Knopf, mal so, mal so.
test('Betreuung: eine vorab erzeugte Dosis der betreuten Person ist abhakbar (#884)', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'Eisen', user_id: userC });
  const medId = med.body.data.id;
  const sched = await call('POST', `/medications/${medId}/schedules`, { time_of_day: '08:00' });

  // So legt der Scheduler ihn an: pending, mit schedule_id, ohne Zutun des Betreuers.
  const logId = db.prepare(`INSERT INTO medication_logs (medication_id, schedule_id, scheduled_at, status)
    VALUES (?, ?, '2026-08-05T08:00', 'pending')`).run(medId, sched.body.data.id).lastInsertRowid;

  asB();
  assert.equal((await call('POST', `/logs/${logId}/take`, {})).status, 404,
    'ohne Betreuung bleibt fremdes Protokoll zu');

  asA();
  const taken = await call('POST', `/logs/${logId}/take`, {});
  assert.equal(taken.status, 200);
  assert.equal(taken.body.data.status, 'taken');

  const back = await call('PATCH', `/logs/${logId}`, { status: 'pending' });
  assert.equal(back.status, 200);
  assert.equal(back.body.data.status, 'pending');
  assert.equal(back.body.data.taken_at, null);

  const skipped = await call('POST', `/logs/${logId}/skip`, {});
  assert.equal(skipped.status, 200);
});

// Dieselbe Luecke, nur nie gemeldet: ein Analyt haengt am Befund wie der
// Zeitplan am Medikament. Anlegen ging, loeschen nicht.
test('Betreuung: Analyt der betreuten Person laesst sich wieder loeschen (#884)', async () => {
  asA();
  const lab = await call('POST', '/labs', { report_date: '2026-08-05', user_id: userC });
  assert.equal(lab.body.data.user_id, userC);
  const resu = await call('POST', `/labs/${lab.body.data.id}/results`, { analyte: 'Ferritin', value_num: 40 });
  assert.equal(resu.status, 201);

  asB();
  assert.equal((await call('DELETE', `/results/${resu.body.data.id}`)).status, 404);

  asA();
  assert.equal((await call('DELETE', `/results/${resu.body.data.id}`)).status, 204);
});

test('Betreuung: niemand wird sein eigener Betreuer, Unbekannte werden abgelehnt', async () => {
  asAdmin();
  const self = await call('PUT', `/caregivers/${userC}`, { caregiver_ids: [userC, userA] });
  assert.equal(self.status, 200);
  assert.deepEqual(self.body.data.caregiver_ids, [userA], 'die Person selbst fällt still heraus');

  const unknown = await call('PUT', `/caregivers/${userC}`, { caregiver_ids: [999999] });
  assert.equal(unknown.status, 400);

  const noList = await call('PUT', `/caregivers/${userC}`, { caregiver_ids: 'alle' });
  assert.equal(noList.status, 400);

  // Aufräumen, damit die Reihenfolge späterer Tests keine Rolle spielt.
  await call('PUT', `/caregivers/${userC}`, { caregiver_ids: [] });
});

test.after(() => { server.close(); });

test('PRN: 0 als Mindestabstand nennt seine Grenze richtig', async () => {
  // Die Meldung sagte „between 0 and 672", wies die 0 aber ab - und das
  // Formularfeld liess sie zu. Wer 0 eintippt, soll lesen, was gilt. Seit
  // #2810 sagt es das Schema (`exclusiveMinimum: 0`) vor der Route.
  asA();
  const res = await call('POST', '/medications', { name: 'Grenzfall', prn: true, min_interval_hours: 0 });
  assert.equal(res.status, 400);
  assert.deepEqual(res.body.fields, [{ path: 'body/min_interval_hours', rule: 'exclusiveMinimum' }]);
});

test('PRN: eine negative Bedarfsdosis wird abgewiesen', async () => {
  // `v.num` nimmt negative Zahlen an (das Budget rechnet damit), und der
  // Bestandsabzug rechnet `stock_qty - dose`: -2 würde den Bestand bei jeder
  // Einnahme ERHÖHEN. Das Formularfeld sperrt das, ein API-Token nicht.
  asA();
  const res = await call('POST', '/medications', { name: 'Minusdosis', prn: true, prn_dose_qty: -2 });
  assert.equal(res.status, 400);

  const ok = await call('POST', '/medications', { name: 'Plusdosis', prn: true, prn_dose_qty: 2 });
  assert.equal(ok.status, 201);
  const patched = await call('PATCH', `/medications/${ok.body.data.id}`, { prn_dose_qty: -1 });
  assert.equal(patched.status, 400);
});

// --------------------------------------------------------
// Dosis und Bestandsabzug als EINE Anfrage (#2069)
//
// Bis #2069 buchte der Client die Dosis und schickte danach ein zweites
// PATCH stock_qty mit einem selbst gerechneten Rest. Scheiterte das zweite,
// stand die Dosis gebucht und der Bestand nicht gezaehlt. `stock_deduct`
// faehrt jetzt mit dem Log, und der Server bucht beides in einer Transaktion.
// --------------------------------------------------------

const stockOf = (id) => db.prepare('SELECT stock_qty FROM medications WHERE id = ?').get(id).stock_qty;

test('Logs: POST taken mit stock_deduct zieht den Bestand in derselben Anfrage ab (#2069)', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'Bestandsprobe', stock_qty: 10 });
  const id = med.body.data.id;
  const res = await call('POST', `/medications/${id}/logs`, {
    status: 'taken', taken_at: '2026-06-04T08:05', dose_qty: 2, stock_deduct: 2,
  });
  assert.equal(res.status, 201);
  assert.equal(stockOf(id), 8);
  // Nur eine genommene Dosis zieht ab.
  await call('POST', `/medications/${id}/logs`, { status: 'skipped', dose_qty: 2, stock_deduct: 2 });
  await call('POST', `/medications/${id}/logs`, { status: 'pending', scheduled_at: '2026-06-05T08:00', stock_deduct: 2 });
  assert.equal(stockOf(id), 8);
  // Nie unter 0.
  await call('POST', `/medications/${id}/logs`, { status: 'taken', stock_deduct: 50 });
  assert.equal(stockOf(id), 0);
});

test('Logs: ein ungueltiger stock_deduct bucht weder Dosis noch Abzug (#2069)', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'Negativprobe', stock_qty: 5 });
  const id = med.body.data.id;
  const res = await call('POST', `/medications/${id}/logs`, { status: 'taken', stock_deduct: -2 });
  assert.equal(res.status, 400);
  assert.equal(stockOf(id), 5);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM medication_logs WHERE medication_id = ?').get(id).n, 0);
});

test('Logs: ohne erfassten Bestand bleibt stock_qty leer (#2069)', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'Ohne Bestand' });
  const id = med.body.data.id;
  const res = await call('POST', `/medications/${id}/logs`, { status: 'taken', stock_deduct: 1 });
  assert.equal(res.status, 201);
  assert.equal(stockOf(id), null);
});

test('Logs: /take mit stock_deduct zieht einmal ab, ein wiederholtes /take nicht noch einmal (#2069)', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'Planprobe', stock_qty: 6 });
  const id = med.body.data.id;
  const pending = await call('POST', `/medications/${id}/logs`, { status: 'pending', scheduled_at: '2026-06-04T08:00' });
  const lid = pending.body.data.id;
  const first = await call('POST', `/logs/${lid}/take`, { stock_deduct: 2 });
  assert.equal(first.status, 200);
  assert.equal(first.body.data.status, 'taken');
  assert.equal(stockOf(id), 4);
  const again = await call('POST', `/logs/${lid}/take`, { stock_deduct: 2 });
  assert.equal(again.status, 200);
  assert.equal(stockOf(id), 4, 'ein schon genommener Eintrag zieht nicht ein zweites Mal ab');
  const bad = await call('POST', `/logs/${lid}/take`, { stock_deduct: 'viel' });
  assert.equal(bad.status, 400);
});

test('Logs: derselbe Idempotency-Key bucht eine verlorene Dosis nur einmal und zieht nur einmal ab (#2069)', async () => {
  // Der Fall aus dem Review: POST kommt an, die Antwort geht verloren, der
  // zweite Tipp schickt dieselbe Anfrage. Ohne Schluessel waeren das zwei Logs
  // und zwei Abzuege; die Bedarfsdosis hat kein Vorkommen, an dem der Server
  // die Wiederholung sonst erkennen koennte.
  asA();
  const med = await call('POST', '/medications', { name: 'Wiederholprobe', prn: true, stock_qty: 10 });
  const id = med.body.data.id;
  const body = { status: 'taken', taken_at: '2026-06-04T08:05', dose_qty: 2, stock_deduct: 2 };
  const key = { 'Idempotency-Key': `dose-${id}-retry` };
  const first = await call('POST', `/medications/${id}/logs`, body, key);
  const again = await call('POST', `/medications/${id}/logs`, body, key);
  assert.equal(first.status, 201);
  assert.equal(again.status, 201);
  assert.equal(again.body.data.id, first.body.data.id, 'die Wiederholung bekommt die erste Antwort');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM medication_logs WHERE medication_id = ?').get(id).n, 1);
  assert.equal(stockOf(id), 8);
});

test('Logs: ein zweiter POST fuer dasselbe geplante Vorkommen legt keinen zweiten Log an und zieht nicht noch einmal ab (#2069)', async () => {
  // Auch ohne Schluessel (API-Clients, ein Tipp nach Ablauf des Schluessels):
  // je schedule_id + scheduled_at gibt es EINEN Eintrag, wie der Scheduler ihn
  // anlegt.
  asA();
  const med = await call('POST', '/medications', { name: 'Vorkommensprobe', stock_qty: 9 });
  const id = med.body.data.id;
  const sched = await call('POST', `/medications/${id}/schedules`, { time_of_day: '08:00', dose_qty: 3 });
  const body = { status: 'taken', scheduled_at: '2026-06-04T08:00', schedule_id: sched.body.data.id, dose_qty: 3, stock_deduct: 3 };
  const first = await call('POST', `/medications/${id}/logs`, body);
  const again = await call('POST', `/medications/${id}/logs`, { ...body, taken_at: '2026-06-04T08:20' });
  assert.equal(first.status, 201);
  assert.equal(again.status, 200);
  assert.equal(again.body.data.id, first.body.data.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM medication_logs WHERE medication_id = ?').get(id).n, 1);
  assert.equal(stockOf(id), 6, 'genau ein Abzug');
  // Ein vorhandener ausstehender Eintrag (Scheduler) wird abgehakt, mit Abzug.
  const pendingAt = '2026-06-05T08:00';
  db.prepare("INSERT INTO medication_logs (medication_id, schedule_id, scheduled_at, status, dose_qty) VALUES (?, ?, ?, 'pending', 3)")
    .run(id, sched.body.data.id, pendingAt);
  const take = await call('POST', `/medications/${id}/logs`, { ...body, scheduled_at: pendingAt });
  assert.equal(take.status, 200);
  assert.equal(take.body.data.status, 'taken');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM medication_logs WHERE medication_id = ?').get(id).n, 2);
  assert.equal(stockOf(id), 3);
});

// #2054: das Formular legte ein neues Medikament und danach jedes Zeitfenster
// einzeln an. Scheiterte ein Zeitfenster, stand das Medikament schon, und ein
// Abbrechen liess es ohne Plan zurueck. POST /medications nimmt den Plan jetzt
// mit und schreibt beides in einer Transaktion: alles oder nichts.
function countMeds(name) {
  return db.prepare('SELECT COUNT(*) AS n FROM medications WHERE name = ?').get(name).n;
}

test('#2054: POST /medications legt Medikament und Einnahmeplan in einem Request an', async () => {
  asA();
  const res = await call('POST', '/medications', {
    name: 'Atomar', schedules: [
      { time_of_day: '20:00', dose_qty: 2 },
      { time_of_day: '08:00', days_mask: 5, dose_qty: 1 },
    ],
  });
  assert.equal(res.status, 201);
  const id = res.body.data.id;
  assert.deepEqual(res.body.data.schedules?.map((s) => s.time_of_day), ['08:00', '20:00']);
  const stored = db.prepare('SELECT time_of_day, days_mask, dose_qty, active FROM medication_schedules WHERE medication_id = ? ORDER BY time_of_day').all(id);
  assert.deepEqual(stored.map((s) => ({ ...s })), [
    { time_of_day: '08:00', days_mask: 5, dose_qty: 1, active: 1 },
    { time_of_day: '20:00', days_mask: null, dose_qty: 2, active: 1 },
  ]);
  await call('DELETE', `/medications/${id}`);
});

test('#2054: ein ungueltiges Zeitfenster weist alles ab, es bleibt kein Medikament stehen', async () => {
  asA();
  const res = await call('POST', '/medications', {
    name: 'Halbangelegt', schedules: [{ time_of_day: '08:00' }, { time_of_day: '09:00', days_mask: 200 }],
  });
  assert.equal(res.status, 400);
  // Seit #2810 nennt das Schema das Zeitfenster und die Regel (vorher der Satz der Route).
  assert.deepEqual(res.body.fields, [{ path: 'body/schedules/1/days_mask', rule: 'maximum' }], 'die Absage nennt das Zeitfenster');
  assert.equal(countMeds('Halbangelegt'), 0);

  for (const schedules of ['08:00', [null], [[]], Array.from({ length: 49 }, () => ({ time_of_day: '08:00' }))]) {
    const bad = await call('POST', '/medications', { name: 'Halbangelegt', schedules });
    assert.equal(bad.status, 400, `abgewiesen: ${JSON.stringify(schedules).slice(0, 40)}`);
  }
  assert.equal(countMeds('Halbangelegt'), 0);
});

test('#2054: scheitert ein Zeitfenster erst beim Schreiben, rollt auch das Medikament zurueck', async () => {
  asA();
  // Ein Fehler NACH der Pruefung (Platte, Constraint): nur die Transaktion
  // haelt das Medikament dann vom Bestand fern.
  db.exec(`CREATE TRIGGER t2054_fail BEFORE INSERT ON medication_schedules
           WHEN NEW.time_of_day = '23:59' BEGIN SELECT RAISE(ABORT, 'boom'); END`);
  try {
    const res = await call('POST', '/medications', {
      name: 'Rollback', schedules: [{ time_of_day: '08:00' }, { time_of_day: '23:59' }],
    });
    assert.equal(res.status, 500);
    assert.equal(countMeds('Rollback'), 0, 'kein Medikament ohne Plan');
    assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM medication_schedules
      WHERE medication_id NOT IN (SELECT id FROM medications)`).get().n, 0);
  } finally {
    db.exec('DROP TRIGGER t2054_fail');
  }
});

test('#2054: ohne schedules bleibt die Antwort die bisherige Zeile', async () => {
  asA();
  const res = await call('POST', '/medications', { name: 'Ohneplan' });
  assert.equal(res.status, 201);
  assert.equal('schedules' in res.body.data, false);
  await call('DELETE', `/medications/${res.body.data.id}`);
});

// --------------------------------------------------------
// Rueckgaengig nach "Eingenommen" nimmt Dosis UND Bestand zurueck (R23, D6)
//
// Bis R23 korrigierte das Zuruecknehmen nur den Eintrag (#701), nie den
// Bestand: eine versehentlich getippte Dosis kostete eine Tablette, die noch im
// Schrank lag. Der Toast bot gar keinen Rueckweg an.
// --------------------------------------------------------

test('R23 D6: /take meldet stock_deducted, /undo stellt Eintrag und Bestand wieder her', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'Undo-Plan', stock_qty: 6 });
  const id = med.body.data.id;
  const sched = await call('POST', `/medications/${id}/schedules`, { time_of_day: '08:00', dose_qty: 2 });
  assert.equal(sched.status, 201);
  const pending = await call('POST', `/medications/${id}/logs`, { status: 'pending', scheduled_at: '2026-06-06T08:00', schedule_id: sched.body.data.id });
  const lid = pending.body.data.id;
  const taken = await call('POST', `/logs/${lid}/take`, { stock_deduct: 2 });
  assert.equal(taken.body.stock_deducted, 2, 'die Antwort nennt, was abging');
  assert.equal(stockOf(id), 4);
  const undo = await call('POST', `/logs/${lid}/undo`, { stock_credit: taken.body.stock_deducted });
  assert.equal(undo.status, 200);
  assert.equal(undo.body.data.status, 'pending', 'ein geplanter Eintrag steht wieder aus');
  assert.equal(undo.body.data.taken_at, null);
  assert.equal(stockOf(id), 6, 'der Bestand ist wieder voll');
  const again = await call('POST', `/logs/${lid}/undo`, { stock_credit: 2 });
  assert.equal(again.status, 409, 'ein zweites Rueckgaengig schreibt nichts gut');
  assert.equal(stockOf(id), 6);
});

test('R23 D6: Bedarfsdosis - /undo loescht den Eintrag und schreibt nur das wirklich Abgezogene gut', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'Undo-Bedarf', prn: true, stock_qty: 0.5 });
  const id = med.body.data.id;
  const res = await call('POST', `/medications/${id}/logs`, { status: 'taken', dose_qty: 1, stock_deduct: 1 });
  assert.equal(res.status, 201);
  assert.equal(res.body.stock_deducted, 0.5, 'nur der Rest ging ab');
  assert.equal(stockOf(id), 0);
  const undo = await call('POST', `/logs/${res.body.data.id}/undo`, { stock_credit: res.body.stock_deducted });
  assert.equal(undo.status, 200);
  assert.equal(undo.body.data.removed, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM medication_logs WHERE medication_id = ?').get(id).n, 0);
  assert.equal(stockOf(id), 0.5, 'nicht mehr als vorher');
});

test('R23 D6: /undo nach "Ausgelassen" schreibt nichts gut, ohne Bestand bleibt er leer, fremd ist 404', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'Undo-Skip', stock_qty: 3 });
  const id = med.body.data.id;
  const skipped = await call('POST', `/medications/${id}/logs`, { scheduled_at: '2026-06-07T08:00', status: 'skipped' });
  const undo = await call('POST', `/logs/${skipped.body.data.id}/undo`, { stock_credit: 2 });
  assert.equal(undo.status, 200);
  assert.equal(undo.body.data.removed, true, 'ohne Zeitplan war der Eintrag die Tat selbst');
  assert.equal(stockOf(id), 3, 'ausgelassen hat nichts abgezogen, also nichts gutzuschreiben');
  const bare = await call('POST', '/medications', { name: 'Undo-Ohne' });
  const log = await call('POST', `/medications/${bare.body.data.id}/logs`, { status: 'taken', stock_deduct: 1 });
  assert.equal(log.body.stock_deducted, 0);
  await call('POST', `/logs/${log.body.data.id}/undo`, { stock_credit: 1 });
  assert.equal(stockOf(bare.body.data.id), null, 'ohne gefuehrten Bestand entsteht keiner');
  const neg = await call('POST', `/medications/${id}/logs`, { status: 'taken', stock_deduct: 1 });
  assert.equal((await call('POST', `/logs/${neg.body.data.id}/undo`, { stock_credit: -1 })).status, 400);
  session = { userId: userB, role: 'member' };
  assert.equal((await call('POST', `/logs/${neg.body.data.id}/undo`, { stock_credit: 1 })).status, 404);
  asA();
});

test('R23 Sicherheit: /undo schreibt nie mehr gut als die Dosis des Eintrags', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'Undo-Deckel', stock_qty: 10 });
  const id = med.body.data.id;
  const taken = await call('POST', `/medications/${id}/logs`, { status: 'taken', dose_qty: 1, stock_deduct: 1 });
  assert.equal(stockOf(id), 9);
  await call('POST', `/logs/${taken.body.data.id}/undo`, { stock_credit: 500 });
  assert.equal(stockOf(id), 10, 'gedeckelt auf die Dosis');
  const noDose = await call('POST', `/medications/${id}/logs`, { status: 'taken' });
  await call('POST', `/logs/${noDose.body.data.id}/undo`, { stock_credit: 5 });
  assert.equal(stockOf(id), 10, 'ohne Dosis keine Gutschrift');
});

// --------------------------------------------------------
// PATCH /logs/:id bucht den Bestand mit (#3176)
//
// Die Korrektur eines Eintrags (das Formular der "Dosis-Eintrag"-Ansicht, um
// eine vergessene Einnahme nachzutragen oder einen Fehlgriff zurueckzunehmen)
// lief bis hierher am Bestand vorbei: nur POST, take, skip und undo buchten.
// Wer eine vergessene Dosis per PATCH nachtrug, sah den Bestand unveraendert.
// --------------------------------------------------------

test('Logs: PATCH auf taken bucht ab, PATCH weg von taken schreibt gut (#3176)', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'Korrekturprobe', stock_qty: 10 });
  const id = med.body.data.id;
  const pending = await call('POST', `/medications/${id}/logs`, { status: 'pending', scheduled_at: '2026-06-08T08:00', dose_qty: 2 });
  const lid = pending.body.data.id;

  // Eine vergessene Dosis nachtragen: PATCH auf taken zieht ab, wie POST/take.
  const taken = await call('PATCH', `/logs/${lid}`, { status: 'taken', taken_at: '2026-06-08T08:05', stock_deduct: 2 });
  assert.equal(taken.status, 200);
  assert.equal(taken.body.stock_deducted, 2, 'die Antwort nennt, was abging');
  assert.equal(stockOf(id), 8);

  // Eine Korrektur, die taken bleibt (nur die Uhrzeit aendert sich), bucht nicht noch einmal.
  const retime = await call('PATCH', `/logs/${lid}`, { taken_at: '2026-06-08T07:50', stock_deduct: 2 });
  assert.equal(retime.status, 200);
  assert.equal(retime.body.stock_deducted, 0, 'taken bleibt taken, kein zweiter Abzug');
  assert.equal(stockOf(id), 8);

  // Zurueck zu pending schreibt den Bestand wieder gut, wie undo.
  const back = await call('PATCH', `/logs/${lid}`, { status: 'pending', stock_credit: 2 });
  assert.equal(back.status, 200);
  assert.equal(back.body.stock_credited, 2, 'die Antwort nennt, was gutgeschrieben wurde');
  assert.equal(back.body.data.taken_at, null);
  assert.equal(stockOf(id), 10, 'der Bestand ist wieder voll');

  // ALTZEILE (vor v291 gebucht, stock_deducted NULL): ohne stock_credit
  // schreibt die Korrektur nichts gut, die Zeile kennt den Abzug nicht. Eine
  // gefuellte Zeile schreibt ihn auch ohne gut (test-health-dose-stock.js).
  await call('PATCH', `/logs/${lid}`, { status: 'taken', stock_deduct: 2 });
  assert.equal(stockOf(id), 8);
  db.prepare('UPDATE medication_logs SET stock_deducted = NULL WHERE id = ?').run(lid);
  await call('PATCH', `/logs/${lid}`, { status: 'skipped' });
  assert.equal(stockOf(id), 8, 'Altzeile, kein stock_credit mitgeschickt: kein Bestand geht zurueck');
});

test('Logs: PATCH schreibt nie mehr gut als die Dosis des Eintrags (#3176)', async () => {
  asA();
  const med = await call('POST', '/medications', { name: 'Korrekturdeckel', stock_qty: 10 });
  const id = med.body.data.id;
  const taken = await call('POST', `/medications/${id}/logs`, { status: 'taken', dose_qty: 1, stock_deduct: 1 });
  assert.equal(stockOf(id), 9);
  await call('PATCH', `/logs/${taken.body.data.id}`, { status: 'pending', stock_credit: 500 });
  assert.equal(stockOf(id), 10, 'gedeckelt auf die Dosis des Eintrags');
});

test('R23 S11: GET /medications?include=schedules,logs bringt Plaene und Eintraege der gelisteten Medikamente mit', async () => {
  // N+1: der Einstieg in die Gesundheit schickte je Medikament zwei Anfragen.
  // Die Liste traegt sie jetzt selbst - und nur fuer die Medikamente, die der
  // Betrachter ohnehin lesen darf.
  asA();
  const mine = (await call('POST', '/medications', { name: 'Buendel-Eigen' })).body.data.id;
  await call('POST', `/medications/${mine}/schedules`, { time_of_day: '07:30' });
  const inWindow = (await call('POST', `/medications/${mine}/logs`, { status: 'pending', scheduled_at: '2031-03-10T07:30' })).body.data.id;
  await call('POST', `/medications/${mine}/logs`, { status: 'pending', scheduled_at: '2031-01-01T07:30' });
  asB();
  const shared = (await call('POST', '/medications', { name: 'Buendel-Familie', visibility: 'family' })).body.data.id;
  const sharedLog = (await call('POST', `/medications/${shared}/logs`, { status: 'pending', scheduled_at: '2031-03-11T09:00' })).body.data.id;
  const hidden = (await call('POST', '/medications', { name: 'Buendel-Privat' })).body.data.id;
  await call('POST', `/medications/${hidden}/logs`, { status: 'pending', scheduled_at: '2031-03-11T09:00' });

  asA();
  const res = await call('GET', '/medications?include=schedules,logs&logs_from=2031-03-01T00:00&logs_to=2031-03-31T23:59');
  assert.equal(res.status, 200);
  const byId = new Map(res.body.data.map((m) => [m.id, m]));
  assert.equal(byId.has(hidden), false, 'Bobs privates Medikament bleibt draussen');
  assert.deepEqual(byId.get(mine).schedules.map((s) => s.time_of_day), ['07:30']);
  assert.deepEqual(byId.get(mine).logs.map((l) => l.id), [inWindow], 'nur Eintraege im Fenster');
  assert.deepEqual(byId.get(shared).logs.map((l) => l.id), [sharedLog]);
  assert.deepEqual(byId.get(shared).schedules, []);
  const allLogIds = res.body.data.flatMap((m) => m.logs.map((l) => l.medication_id));
  assert.ok(!allLogIds.includes(hidden), 'kein Eintrag eines fremden privaten Medikaments');

  const plain = await call('GET', '/medications');
  assert.ok(plain.body.data.every((m) => !('schedules' in m) && !('logs' in m)), 'ohne include bleibt die Liste, wie sie war');
  for (const id of [mine, shared, hidden]) db.prepare('DELETE FROM medications WHERE id = ?').run(id);
});

// Phase 2 B9: GET /caregivers and PUT /caregivers/:subjectId hold their whole answer
// and the table behind it before the grant table moves behind server/authorize/.
// Held elsewhere already: 403 for a non-admin, the person herself dropped and an
// unknown id refused (tests above, status and list only); a deactivated caregiver
// or subject (test-user-deactivation.js, status and reason only).
// With PRAGMA reverse_unordered_selects a list without ORDER BY comes back
// reversed, so the order is held as a promise, not as a planner accident.
test('B9: caregivers - whole answers and the table after each write', async () => {
  const saved = db.prepare('SELECT subject_id, caregiver_id FROM health_care_grants ORDER BY rowid').all();
  db.prepare('DELETE FROM health_care_grants').run();
  const add = (/** @type {string} */ name) => Number(db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
    VALUES (?, ?, '$2b$12$x', 'member')`).run(`b9${name}`, `B9 ${name}`).lastInsertRowid);
  const [d, e, f, g] = ['d', 'e', 'f', 'g'].map(add);
  const table = () => db.prepare('SELECT subject_id, caregiver_id FROM health_care_grants ORDER BY rowid').all()
    .map((/** @type {any} */ r) => [r.subject_id, r.caregiver_id]);
  const deactivate = (/** @type {number} */ id) => db.prepare("UPDATE users SET deactivated_at = '2026-01-01T00:00:00Z' WHERE id = ?").run(id);
  db.pragma('reverse_unordered_selects = ON');
  try {
    // Entered against the sorted order.
    const grant = db.prepare('INSERT INTO health_care_grants (subject_id, caregiver_id) VALUES (?, ?)');
    grant.run(e, g); grant.run(e, f); grant.run(d, g); grant.run(d, f);
    asAdmin();
    const list = await call('GET', '/caregivers');
    assert.equal(list.status, 200);
    assert.deepEqual(list.body, { data: { [d]: [f, g], [e]: [f, g] } });

    const put = (/** @type {number} */ subject, /** @type {unknown} */ ids) => call('PUT', `/caregivers/${subject}`, { caregiver_ids: ids });

    // Replace: the stored list goes, the new one is written in the given order.
    let r = await put(d, [g, userA]);
    assert.deepEqual([r.status, r.body], [200, { data: { subject_id: d, caregiver_ids: [g, userA] } }]);
    assert.deepEqual(table(), [[e, g], [e, f], [d, g], [d, userA]]);
    // Shorten.
    r = await put(d, [userA]);
    assert.deepEqual([r.status, r.body], [200, { data: { subject_id: d, caregiver_ids: [userA] } }]);
    assert.deepEqual(table(), [[e, g], [e, f], [d, userA]]);
    // Duplicates, a string id and the person herself fall out silently.
    r = await put(d, [f, String(f), f, d, g]);
    assert.deepEqual([r.status, r.body], [200, { data: { subject_id: d, caregiver_ids: [f, g] } }]);
    assert.deepEqual(table(), [[e, g], [e, f], [d, f], [d, g]]);
    // Empty.
    r = await put(d, []);
    assert.deepEqual([r.status, r.body], [200, { data: { subject_id: d, caregiver_ids: [] } }]);
    assert.deepEqual(table(), [[e, g], [e, f]]);
    // Unknown id: refused, nothing written.
    r = await put(d, [f, 999999]);
    assert.deepEqual([r.status, r.body], [400, { error: 'caregiver_ids contains an unknown user.', code: 400 }]);
    assert.deepEqual(table(), [[e, g], [e, f]]);
    // Invalid subject, unknown subject, no list.
    // Seit #2810 sind Pfad-ID und Liste Sache des Schemas (vorher 'Invalid user_id.'
    // und 'caregiver_ids must be an array.' der Route).
    r = await call('PUT', '/caregivers/abc', { caregiver_ids: [f] });
    assert.deepEqual([r.status, r.body.fields], [400, [{ path: 'path/subjectId', rule: 'type' }]]);
    r = await put(999999, [f]);
    assert.deepEqual([r.status, r.body], [404, { error: 'User not found.', code: 404 }]);
    r = await put(d, 'f');
    assert.deepEqual([r.status, r.body.fields], [400, [{ path: 'body/caregiver_ids', rule: 'type' }]]);

    // A deactivated caregiver: stored stays allowed, new is refused.
    deactivate(g);
    r = await put(e, [f, g]);
    assert.deepEqual([r.status, r.body], [200, { data: { subject_id: e, caregiver_ids: [f, g] } }]);
    assert.deepEqual(table(), [[e, f], [e, g]]);
    r = await put(d, [f, g]);
    assert.deepEqual([r.status, r.body], [400, {
      error: `A deactivated account cannot be a caregiver - user ${g}.`, code: 400, reason: 'account_deactivated',
    }]);
    assert.deepEqual(table(), [[e, f], [e, g]]);
    // A deactivated subject: the stored list may stay or shrink, nobody new comes in.
    deactivate(e);
    r = await put(e, [g, f]);
    assert.deepEqual([r.status, r.body], [200, { data: { subject_id: e, caregiver_ids: [g, f] } }]);
    assert.deepEqual(table(), [[e, g], [e, f]]);
    r = await put(e, [f, userA]);
    assert.deepEqual([r.status, r.body], [400, {
      error: 'A deactivated account cannot get new caregivers.', code: 400, reason: 'account_deactivated',
    }]);
    assert.deepEqual(table(), [[e, g], [e, f]]);
    r = await put(e, [f]);
    assert.deepEqual([r.status, r.body], [200, { data: { subject_id: e, caregiver_ids: [f] } }]);
    assert.deepEqual(table(), [[e, f]]);

    const after = await call('GET', '/caregivers');
    assert.deepEqual([after.status, after.body], [200, { data: { [e]: [f] } }]);
    db.prepare('DELETE FROM health_care_grants').run();
    assert.deepEqual((await call('GET', '/caregivers')).body, { data: {} });
  } finally {
    db.pragma('reverse_unordered_selects = OFF');
    db.prepare('DELETE FROM health_care_grants').run();
    for (const row of saved) db.prepare('INSERT INTO health_care_grants (subject_id, caregiver_id) VALUES (?, ?)').run(row.subject_id, row.caregiver_id);
    for (const id of [d, e, f, g]) db.prepare('DELETE FROM users WHERE id = ?').run(id);
  }
});

// --------------------------------------------------------
// Einnahmeprotokoll: zurueckblaettern (#2879)
// --------------------------------------------------------

const logUser = (/** @type {string} */ name) => Number(db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
  VALUES (?, ?, '$2b$12$x', 'member')`).run(name, name).lastInsertRowid);
const logMed = (/** @type {number} */ userId, /** @type {string} */ visibility, createdAt = '2020-01-01T00:00:00Z') => Number(db.prepare(
  'INSERT INTO medications (user_id, name, visibility, created_at) VALUES (?, ?, ?, ?)',
).run(userId, `med-${visibility}`, visibility, createdAt).lastInsertRowid);
/** @type {(medId: number, at: string | null, status?: string, scheduleId?: number | null) => number} */
const logRow = (medId, at, status = 'pending', scheduleId = null) => Number(db.prepare(
  'INSERT INTO medication_logs (medication_id, schedule_id, scheduled_at, status) VALUES (?, ?, ?, ?)',
).run(medId, scheduleId, at, status).lastInsertRowid);
const as = (/** @type {number} */ userId) => { session = { userId, role: 'member' }; };

/** Alle Seiten ab `before`, wie "Aeltere Eintraege anzeigen" sie holt. */
/** @param {string} query @param {number} [limit] @param {string | null} [before] @returns {Promise<any[]>} */
async function allPages(query, limit = 4, before = null) {
  const rows = [];
  let cursor = before;
  do {
    const res = await call('GET', `/logs?limit=${limit}${query}${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.data.length <= limit, 'nie mehr als eine Seite');
    rows.push(...res.body.data);
    cursor = res.body.next_cursor;
  } while (cursor);
  return rows;
}

test('#2879: das Protokoll laesst sich ohne Grenze und ohne Luecken zurueckblaettern', async () => {
  const owner = logUser('pager');
  const med = logMed(owner, 'private');
  const other = logMed(owner, 'private');
  const ids = [];
  // Zwei Eintraege je Zeitpunkt: die Seitengrenze faellt mitten in einen Gleichstand.
  for (let day = 1; day <= 15; day += 1) {
    const at = `2025-03-${String(day).padStart(2, '0')}T08:00`;
    ids.push(logRow(med, at, 'taken'), logRow(other, at, 'skipped'));
  }
  as(owner);
  const rows = await allPages(`&user_id=${owner}`, 5);
  assert.deepEqual(rows.map((r) => r.id), [...ids].reverse(), 'neueste zuerst, jeder genau einmal');

  const first = await call('GET', `/logs?user_id=${owner}`);
  assert.equal(first.body.data.length, 20, 'ohne limit eine Seite von 20');

  // Ein neuer Eintrag zwischen zwei Seiten verschiebt nichts.
  const page = await call('GET', `/logs?user_id=${owner}&limit=5`);
  logRow(med, '2025-04-01T08:00', 'taken');
  const rest = await allPages(`&user_id=${owner}`, 5, page.body.next_cursor);
  assert.deepEqual([...page.body.data, ...rest].map((r) => r.id), [...ids].reverse());

  assert.equal((await call('GET', '/logs?limit=101')).status, 400);
  assert.equal((await call('GET', '/logs?before=gestern')).status, 400);
});

test('#2879: keine Seite zeigt, was der Betrachter nicht lesen darf', async () => {
  const owner = logUser('owner-2879');
  const member = logUser('member-2879');
  const carer = logUser('carer-2879');
  const open = logMed(owner, 'family');
  const secret = logMed(owner, 'private');
  /** @type {number[]} */
  const openIds = [];
  /** @type {number[]} */
  const secretIds = [];
  for (let day = 1; day <= 9; day += 1) {
    openIds.push(logRow(open, `2025-05-0${day}T08:00`));
    secretIds.push(logRow(secret, `2025-05-0${day}T09:00`));
  }
  const sorted = (/** @type {any[]} */ rows) => rows.map((r) => r.id).sort((a, b) => a - b);

  as(member);
  assert.deepEqual(sorted(await allPages(`&user_id=${owner}`, 2)), openIds);
  const unfiltered = sorted(await allPages('', 2));
  assert.equal(unfiltered.filter((id) => secretIds.includes(id)).length, 0, 'auch ohne user_id nichts Privates');
  // Ein Cursor ist nur eine Stelle: von einem privaten Eintrag aus gibt es trotzdem nur Offenes.
  const forged = await allPages(`&user_id=${owner}`, 2, `2025-05-09T09:00_${secretIds.at(-1)}`);
  assert.deepEqual(sorted(forged), openIds);

  db.prepare('INSERT INTO health_care_grants (subject_id, caregiver_id) VALUES (?, ?)').run(owner, carer);
  as(carer);
  const page = await call('GET', `/logs?user_id=${owner}&limit=4`);
  assert.ok(page.body.data.some((/** @type {any} */ r) => secretIds.includes(r.id)), 'die Betreuung sieht auch Privates');
  // Entzogen zwischen zwei Seiten: die naechste kennt das Recht nicht mehr.
  db.prepare('DELETE FROM health_care_grants WHERE caregiver_id = ?').run(carer);
  const after = await allPages(`&user_id=${owner}`, 4, page.body.next_cursor);
  assert.ok(after.length > 0);
  assert.equal(after.filter((r) => secretIds.includes(r.id)).length, 0);
});

test('#2879: verpasst ist nur eine geplante Dosis, die nach ihrem Tag noch offen ist', async () => {
  const { todayKey } = await import('../server/utils/timezone.js');
  const { addLocalDays } = await import('../public/shared/date.ts');
  const owner = logUser('missed-2879');
  const med = logMed(owner, 'private');
  as(owner);
  const setZone = db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('household_timezone', ?)");
  const missed = async () => new Map((await allPages(`&user_id=${owner}`, 100)).map((r) => [r.id, r.missed]));
  try {
    // 25 Stunden auseinander: was "heute" ist, sagt allein die Haushaltszone.
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      setZone.run(zone);
      db.prepare('DELETE FROM medication_logs WHERE medication_id = ?').run(med);
      const today = todayKey(db);
      const stillDue = logRow(med, `${today}T00:00`);
      const yesterday = logRow(med, `${addLocalDays(today, -1)}T23:59`);
      const result = await missed();
      assert.equal(result.get(stillDue), false, `${zone}: heute steht noch aus`);
      assert.equal(result.get(yesterday), true, `${zone}: gestern ist verpasst`);
    }

    setZone.run('Europe/Berlin');
    db.prepare('DELETE FROM medication_logs WHERE medication_id = ?').run(med);
    const taken = logRow(med, '2025-06-01T08:00', 'taken');
    const skipped = logRow(med, '2025-06-02T08:00', 'skipped');
    const asNeeded = logRow(med, null);
    // Angelegt am 10.06. um 15:00 Berlin: die Zeile fuer 08:00 desselben Tages war nie faellig.
    const late = logMed(owner, 'private', '2025-06-10T13:00:00Z');
    const beforeStart = logRow(late, '2025-06-10T08:00');
    const afterStart = logRow(late, '2025-06-10T20:00');
    const schedule = Number(db.prepare(`INSERT INTO medication_schedules
      (medication_id, time_of_day, start_date, end_date, created_at)
      VALUES (?, '08:00', '2025-06-05', '2025-06-20', '2020-01-01T00:00:00Z')`).run(med).lastInsertRowid);
    const beforeSchedule = logRow(med, '2025-06-04T08:00', 'pending', schedule);
    const inSchedule = logRow(med, '2025-06-05T08:00', 'pending', schedule);
    const afterSchedule = logRow(med, '2025-06-21T08:00', 'pending', schedule);

    const result = await missed();
    assert.deepEqual(
      [taken, skipped, asNeeded, beforeStart, afterStart, beforeSchedule, inSchedule, afterSchedule].map((id) => result.get(id)),
      [false, false, false, false, true, false, true, false],
    );
  } finally {
    db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
  }
});

test('#2879: nach dem letzten Einnahmetag des Medikaments ist nichts verpasst (#1942)', async () => {
  const { isMissedDose } = await import('../server/services/medication-missed.ts');
  const context = { todayKey: '2026-10-05', timeZone: 'Europe/Berlin', medication: { end_date: '2026-09-30' } };
  const at = (/** @type {string} */ scheduled_at) => isMissedDose({ status: 'pending', scheduled_at }, context);
  assert.equal(at('2026-09-30T08:00'), true);
  assert.equal(at('2026-10-01T08:00'), false);
});
