/**
 * Modul: Health-API-Test, Bestand je Dosis-Eintrag (#3176, Codex an #3232)
 * Zweck: Was eine Buchung wirklich vom Bestand abzog, steht in der Zeile
 *        (`medication_logs.stock_deducted`, v291), und genau das geht beim
 *        Zuruecknehmen wieder zurueck - ueber PATCH (Dialog "Dosis-Eintrag")
 *        wie ueber /undo (Toast), skip und ein wiederholtes POST: genau er,
 *        gleich was der Client als `stock_credit` schickt. Bis hierher
 *        deckelte die Gutschrift nur auf die Dosis: bei 0,5 Tabletten Rest und
 *        einer Dosis von 1 ging 0,5 ab, der Dialog schrieb beim Wieder-Oeffnen
 *        aber die volle Dosis gut, und der Bestand stand danach hoeher als
 *        vorher. Altzeilen (Spalte NULL) nehmen den Client-Wert, auf die Dosis
 *        gedeckelt.
 * Ausfuehren: node --test test/test-health-dose-stock.js (Teil von test:health-api)
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
// @ts-expect-error better-sqlite3-multiple-ciphers ships no type declarations (TS7016)
import Database from 'better-sqlite3-multiple-ciphers';
import { createHealthApp } from './health-app.js';
import { buildMigratedDatabase } from './helpers/migrated-database.js';

process.env.DB_PATH = ':memory:';

const { MIGRATIONS, _setTestDatabase } = await import('../server/db.js');

const db = buildMigratedDatabase(Database, MIGRATIONS);
_setTestDatabase(db);

const userA = db.prepare(`INSERT INTO users (username, display_name, password_hash, role)
  VALUES ('alice', 'Alice', '$2b$12$x', 'member')`).run().lastInsertRowid;

const app = await createHealthApp({
  auth: (req, _res, next) => {
    req.authUserId = userA;
    req.authRole = 'member';
    req.session = { userId: userA, role: 'member' };
    next();
  },
});
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', () => r(null)));
const address = /** @type {import('node:net').AddressInfo} */ (server.address());
const base = `http://127.0.0.1:${address.port}/api/v1/health`;
test.after(() => { server.close(); });

/**
 * @param {string} method
 * @param {string} path
 * @param {Record<string, unknown>} [body]
 */
async function call(method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** @param {number} id */
const stockOf = (id) => db.prepare('SELECT stock_qty FROM medications WHERE id = ?').get(id).stock_qty;
/** @param {number} lid */
const storedOf = (lid) => db.prepare('SELECT stock_deducted FROM medication_logs WHERE id = ?').get(lid).stock_deducted;

/**
 * Ein Medikament mit Bestand und Zeitplan (Dosis 1) samt offenem Eintrag.
 * @param {string} name
 * @param {number} stock
 */
async function pendingEntry(name, stock) {
  const med = await call('POST', '/medications', { name, stock_qty: stock });
  const id = med.body.data.id;
  const sched = await call('POST', `/medications/${id}/schedules`, { time_of_day: '08:00', dose_qty: 1 });
  const pending = await call('POST', `/medications/${id}/logs`, {
    status: 'pending', scheduled_at: '2026-06-10T08:00', schedule_id: sched.body.data.id, dose_qty: 1,
  });
  assert.equal(pending.status, 201);
  return { id, lid: pending.body.data.id, sid: sched.body.data.id };
}

test('Dialog: abhaken bei 0,5 Rest und Dosis 1, wieder offen - der Bestand steht wieder bei 0,5', async () => {
  const { id, lid } = await pendingEntry('Rest-Dialog', 0.5);
  // Genau, was der Dialog schickt: die Dosis des Eintrags, in beide Richtungen.
  const taken = await call('PATCH', `/logs/${lid}`, { status: 'taken', taken_at: '2026-06-10T08:05', stock_deduct: 1 });
  assert.equal(taken.status, 200);
  assert.equal(taken.body.stock_deducted, 0.5, 'nur der Rest ging ab');
  assert.equal(stockOf(id), 0);

  const reopened = await call('PATCH', `/logs/${lid}`, { status: 'pending', stock_credit: 1 });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.body.stock_credited, 0.5, 'gutgeschrieben wird der gespeicherte Abzug, nicht die Dosis');
  assert.equal(stockOf(id), 0.5, 'kein Bestand aus dem Nichts');
  assert.equal(storedOf(lid), null, 'nach der Gutschrift ist nichts mehr offen');

  // Ein zweiter Durchgang bucht wieder genau, was da ist.
  await call('PATCH', `/logs/${lid}`, { status: 'taken', stock_deduct: 1 });
  assert.equal(stockOf(id), 0);
  assert.equal(storedOf(lid), 0.5, 'die Zeile haelt den echten Abzug');
  await call('PATCH', `/logs/${lid}`, { status: 'skipped', stock_credit: 1 });
  assert.equal(stockOf(id), 0.5);
  // Weniger als abging verlangt: trotzdem geht der ganze Abzug zurueck.
  await call('PATCH', `/logs/${lid}`, { status: 'taken', stock_deduct: 1 });
  const partial = await call('PATCH', `/logs/${lid}`, { status: 'pending', stock_credit: 0.25 });
  assert.equal(partial.body.stock_credited, 0.5);
  assert.equal(stockOf(id), 0.5);
});

test('Undo: abhaken bei 0,5 Rest und Dosis 1, zuruecknehmen - die Gutschrift kommt aus der Zeile', async () => {
  const { id, lid } = await pendingEntry('Rest-Undo', 0.5);
  const taken = await call('POST', `/logs/${lid}/take`, { stock_deduct: 1 });
  assert.equal(taken.body.stock_deducted, 0.5);
  // Ein Client, der die Antwort nicht mehr kennt (anderer Tab, neu geladen),
  // schickt die Dosis - gutgeschrieben wird trotzdem nur, was abging.
  const undo = await call('POST', `/logs/${lid}/undo`, { stock_credit: 1 });
  assert.equal(undo.status, 200);
  assert.equal(undo.body.data.status, 'pending');
  assert.equal(stockOf(id), 0.5, 'nicht mehr als vorher');
  assert.equal(storedOf(lid), null);

  // Der Toast schickt, was die Antwort nannte - auch das geht genau zurueck.
  const again = await call('POST', `/logs/${lid}/take`, { stock_deduct: 1 });
  assert.equal(stockOf(id), 0);
  assert.equal(storedOf(lid), 0.5, 'die Zeile haelt den echten Abzug');
  await call('POST', `/logs/${lid}/undo`, { stock_credit: again.body.stock_deducted });
  assert.equal(stockOf(id), 0.5);


  // Bedarfsdosis: POST .../logs schreibt den Abzug ebenso in die neue Zeile.
  const prn = await call('POST', `/medications/${id}/logs`, { status: 'taken', dose_qty: 1, stock_deduct: 1 });
  assert.equal(prn.status, 201);
  assert.equal(storedOf(prn.body.data.id), 0.5);
  await call('POST', `/logs/${prn.body.data.id}/undo`, { stock_credit: 1 });
  assert.equal(stockOf(id), 0.5);
});

test('Ohne gefuehrten Bestand: der Abzug ist 0, und das Zuruecknehmen erzeugt keinen', async () => {
  const med = await call('POST', '/medications', { name: 'Ohne-Bestand' });
  const id = med.body.data.id;
  const log = await call('POST', `/medications/${id}/logs`, { status: 'taken', dose_qty: 1, stock_deduct: 1 });
  assert.equal(storedOf(log.body.data.id), 0, 'nichts abgezogen ist eine bekannte Tatsache, nicht NULL');
  // Der Bestand wird erst danach erfasst: die alte Einnahme hat nichts abgezogen.
  db.prepare('UPDATE medications SET stock_qty = 3 WHERE id = ?').run(id);
  await call('PATCH', `/logs/${log.body.data.id}`, { status: 'pending', stock_credit: 1 });
  assert.equal(stockOf(id), 3, 'nichts gutzuschreiben');
});

test('Altzeile (stock_deducted NULL): Client-Wert, gedeckelt auf die Dosis, wie bisher', async () => {
  const { id, lid } = await pendingEntry('Altzeile', 10);
  await call('PATCH', `/logs/${lid}`, { status: 'taken', stock_deduct: 1 });
  assert.equal(stockOf(id), 9);
  // Vor v291 gebucht: die Zeile weiss nicht, was abging.
  db.prepare('UPDATE medication_logs SET stock_deducted = NULL WHERE id = ?').run(lid);
  const reopened = await call('PATCH', `/logs/${lid}`, { status: 'pending', stock_credit: 5 });
  assert.equal(reopened.body.stock_credited, 1, 'auf die Dosis gedeckelt');
  assert.equal(stockOf(id), 10);

  await call('POST', `/logs/${lid}/take`, { stock_deduct: 1 });
  db.prepare('UPDATE medication_logs SET stock_deducted = NULL WHERE id = ?').run(lid);
  await call('POST', `/logs/${lid}/undo`, { stock_credit: 0.25 });
  assert.equal(stockOf(id), 9.25, 'der Client-Wert unter der Dosis gilt');
  await call('POST', `/logs/${lid}/take`, { stock_deduct: 1 });
  db.prepare('UPDATE medication_logs SET stock_deducted = NULL WHERE id = ?').run(lid);
  await call('POST', `/logs/${lid}/undo`, {});
  assert.equal(stockOf(id), 8.25, 'ohne Client-Wert keine Gutschrift');
});

// --------------------------------------------------------
// JEDER WEG WEG VON `taken` SCHREIBT GUT (Koordination zu #3232): auch /skip
// und ein wiederholtes POST .../logs, die bis hierher nichts gutschrieben -
// ueber API oder MCP stand danach ein ausgelassener Eintrag, dessen Dosis
// weiter vom Bestand fehlte. Der Bestand bildet ab, was eingenommen wurde,
// gleich auf welchem Weg. Gutgeschrieben wird der gespeicherte Abzug; eine
// Altzeile ohne ihn bucht hier wie bisher nichts (kein Client-Betrag).
// --------------------------------------------------------

test('/skip auf einen genommenen Eintrag schreibt den gespeicherten Abzug gut', async () => {
  const { id, lid } = await pendingEntry('Rest-Skip', 0.5);
  await call('POST', `/logs/${lid}/take`, { stock_deduct: 1 });
  assert.equal(stockOf(id), 0);
  const skipped = await call('POST', `/logs/${lid}/skip`, {});
  assert.equal(skipped.status, 200);
  assert.equal(skipped.body.data.status, 'skipped');
  assert.equal(stockOf(id), 0.5, 'ausgelassen heisst: nichts eingenommen, nichts fehlt');
  assert.equal(storedOf(lid), null);
  // Ein zweites /skip bucht nichts mehr.
  await call('POST', `/logs/${lid}/skip`, {});
  assert.equal(stockOf(id), 0.5);

  // Altzeile: nichts bekannt, nichts gutgeschrieben - wie bisher.
  await call('POST', `/logs/${lid}/take`, { stock_deduct: 1 });
  db.prepare('UPDATE medication_logs SET stock_deducted = NULL WHERE id = ?').run(lid);
  await call('POST', `/logs/${lid}/skip`, {});
  assert.equal(stockOf(id), 0);
});

test('Ein wiederholtes POST .../logs, das einen genommenen Eintrag verlaesst, schreibt gut', async () => {
  const { id, lid, sid } = await pendingEntry('Rest-Wiederholung', 0.5);
  const occurrence = { scheduled_at: '2026-06-10T08:00', schedule_id: sid };
  const taken = await call('POST', `/medications/${id}/logs`, { ...occurrence, status: 'taken', stock_deduct: 1 });
  assert.equal(taken.status, 200);
  assert.equal(taken.body.data.id, lid, 'derselbe Eintrag, kein zweiter');
  assert.equal(stockOf(id), 0);
  const skipped = await call('POST', `/medications/${id}/logs`, { ...occurrence, status: 'skipped' });
  assert.equal(skipped.status, 200);
  assert.equal(stockOf(id), 0.5, 'kein Bestand verloren');
  assert.equal(storedOf(lid), null);

  await call('POST', `/medications/${id}/logs`, { ...occurrence, status: 'taken', stock_deduct: 1 });
  assert.equal(stockOf(id), 0);
  await call('POST', `/medications/${id}/logs`, { ...occurrence, status: null });
  assert.equal(stockOf(id), 0.5, 'auch zurueck auf pending');
  // taken -> taken bucht weder ab noch gut.
  await call('POST', `/medications/${id}/logs`, { ...occurrence, status: 'taken', stock_deduct: 1 });
  await call('POST', `/medications/${id}/logs`, { ...occurrence, status: 'taken', stock_deduct: 1 });
  assert.equal(stockOf(id), 0);
  assert.equal(storedOf(lid), 0.5);
});

// --------------------------------------------------------
// DER GESPEICHERTE ABZUG IST DER BETRAG, NICHT NUR DIE OBERGRENZE
// (Koordination zu #3232). "`{}` schreibt nichts gut" war eine Kruecke aus der
// Zeit, als der Server den Abzug nicht kannte. Steht er in der Zeile, geht er
// auf jedem Weg weg von `taken` genau zurueck, gleich was `stock_credit` sagt.
// --------------------------------------------------------

test('Gefuellte Zeile: PATCH auf pending ohne stock_credit schreibt den gespeicherten Abzug gut', async () => {
  const { id, lid } = await pendingEntry('Ohne-Betrag', 0.5);
  await call('PATCH', `/logs/${lid}`, { status: 'taken', stock_deduct: 1 });
  assert.equal(stockOf(id), 0);
  const reopened = await call('PATCH', `/logs/${lid}`, { status: 'pending' });
  assert.equal(reopened.body.stock_credited, 0.5);
  assert.equal(stockOf(id), 0.5, 'der Bestand steht wieder bei 0,5');

  // Ebenso undo mit `{}` und mit einem kleineren Betrag als dem Abzug.
  await call('POST', `/logs/${lid}/take`, { stock_deduct: 1 });
  await call('POST', `/logs/${lid}/undo`, {});
  assert.equal(stockOf(id), 0.5, 'undo {} schreibt den Abzug gut');
  await call('POST', `/logs/${lid}/take`, { stock_deduct: 1 });
  await call('POST', `/logs/${lid}/undo`, { stock_credit: 0.1 });
  assert.equal(stockOf(id), 0.5, 'der Client-Betrag zaehlt nicht, wo der Abzug bekannt ist');
});

// --------------------------------------------------------
// Review zu #3232: Loeschen, negativer Bestand, Antwort von undo.
// --------------------------------------------------------

test('DELETE eines genommenen Eintrags ohne Plan schreibt den gespeicherten Abzug gut, eine Altzeile nicht', async () => {
  const med = await call('POST', '/medications', { name: 'Loeschprobe', prn: true, stock_qty: 0.5 });
  const id = med.body.data.id;
  const taken = await call('POST', `/medications/${id}/logs`, { status: 'taken', dose_qty: 1, stock_deduct: 1 });
  assert.equal(stockOf(id), 0);
  // Der Dialog loescht erst nach der Toast-Frist (deleteRowWithUndo): beim
  // Server kommt nur das endgueltige DELETE an, die Gutschrift ist es auch.
  const removed = await call('DELETE', `/logs/${taken.body.data.id}`);
  assert.equal(removed.status, 200);
  assert.equal(stockOf(id), 0.5, 'eine geloeschte Einnahme fehlt nicht mehr im Bestand');

  // Ein ausgelassener Eintrag hat nichts abgezogen.
  const skipped = await call('POST', `/medications/${id}/logs`, { status: 'skipped', dose_qty: 1 });
  await call('DELETE', `/logs/${skipped.body.data.id}`);
  assert.equal(stockOf(id), 0.5);

  // Altzeile: nichts bekannt, nichts gutgeschrieben - wie bisher.
  const legacy = await call('POST', `/medications/${id}/logs`, { status: 'taken', dose_qty: 1, stock_deduct: 1 });
  db.prepare('UPDATE medication_logs SET stock_deducted = NULL WHERE id = ?').run(legacy.body.data.id);
  await call('DELETE', `/logs/${legacy.body.data.id}`);
  assert.equal(stockOf(id), 0);
});

test('Bestand 0: der Abzug ist nie negativ, gespeichert 0, Gutschrift 0', async () => {
  // Ein negativer Bestand selbst ist seit #3313 kein Fall mehr, den die API
  // annimmt (stock_qty: { minimum: 0 }) - ein bereits gespeicherter negativer
  // Wert wird per Migration (v293, test-medication-stock-floor-migration.js)
  // auf 0 gebracht. Was bleibt: der Abzug darf auf einem Bestand von 0 nicht
  // selbst negativ werden.
  const { id, lid } = await pendingEntry('Nullbestand', 0);
  const taken = await call('PATCH', `/logs/${lid}`, { status: 'taken', stock_deduct: 1 });
  assert.equal(taken.body.stock_deducted, 0, 'von 0 geht nichts ab');
  assert.equal(storedOf(lid), 0);
  const after = stockOf(id);
  const back = await call('PATCH', `/logs/${lid}`, { status: 'pending' });
  assert.equal(back.body.stock_credited, 0);
  assert.equal(stockOf(id), after, 'die Gutschrift bewegt nichts');
});

test('ein negativer Bestand wird abgewiesen (#3313)', async () => {
  // Das Formularfeld sperrt einen negativen Wert (min="0",
  // public/pages/health/dialogs/med.ts), ein API-Token oder MCP-Client nicht
  // - genau wie bei prn_dose_qty (test-health-api.js).
  const res = await call('POST', '/medications', { name: 'Minusbestand', stock_qty: -3 });
  assert.equal(res.status, 400);

  const ok = await call('POST', '/medications', { name: 'Plusbestand', stock_qty: 2 });
  assert.equal(ok.status, 201);
  const patched = await call('PATCH', `/medications/${ok.body.data.id}`, { stock_qty: -1 });
  assert.equal(patched.status, 400);
});

test('undo meldet stock_credited wie PATCH', async () => {
  const { id, lid } = await pendingEntry('Undo-Antwort', 0.5);
  await call('POST', `/logs/${lid}/take`, { stock_deduct: 1 });
  const undo = await call('POST', `/logs/${lid}/undo`, {});
  assert.equal(undo.status, 200);
  assert.equal(undo.body.stock_credited, 0.5);
  assert.equal(stockOf(id), 0.5);
  const prn = await call('POST', `/medications/${id}/logs`, { status: 'skipped', dose_qty: 1 });
  const undoSkip = await call('POST', `/logs/${prn.body.data.id}/undo`, {});
  assert.deepEqual(undoSkip.body, { data: { id: prn.body.data.id, removed: true }, stock_credited: 0 });
});
