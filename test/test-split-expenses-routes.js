/**
 * Test: Split-Expenses-Routen (Härtung)
 * Zweck: End-to-End über den echten Router - Autorisierung (requireGroupAccess,
 *        canManageGroup, Gast-Confinement) und Geld-/Ledger-Integrität
 *        (Ausgabe -> Salden, Settlement, Edit/Delete-Ledger-Konsistenz). Die
 *        reine Split-Mathematik liegt bereits in test-split-expenses.js; hier
 *        geht es um die Route-/Zugriffs-Schicht, die zuvor ungetestet war.
 * Ausführen: node --test test/test-split-expenses-routes.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import crypto from 'node:crypto';

const dbmod = await import('../server/db.js');
const { default: splitRouter } = await import('../server/routes/split-expenses/index.ts');
const { defaultEmptyBody } = await import('../server/middleware/empty-body.js');
const { createErrorHandler } = await import('../server/middleware/error-handler.js');
const db = dbmod.get();

// --- Nutzer: Owner + In-Gruppen-Manager + einfaches Mitglied + Aussenstehender + System-Admin ---
function mkUser(username, role = 'member') {
  return db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role) VALUES (?, ?, 'x', ?)`,
  ).run(username, username.toUpperCase(), role).lastInsertRowid;
}
const OWNER = mkUser('owner');
const MGR = mkUser('mgr');
const MEM = mkUser('mem');
const OUTSIDER = mkUser('outsider');
const ADMIN = mkUser('admin', 'admin');

// Aktueller Akteur pro Request (die Middleware liest ihn zur Request-Zeit).
let actor = { id: OWNER, role: 'member' };
function as(id, role = 'member') { actor = { id, role }; }

const app = express();
app.use(express.json());
app.use(defaultEmptyBody);
app.use((req, _res, next) => {
  req.authUserId = actor.id;
  req.authRole = actor.role;
  // cookieSession: eine Sitzung, die neben einem API-Token mitkommt - requireAuth
  // setzt authUserId/authRole dann aus dem Token, req.session bleibt die Sitzung.
  req.session = actor.cookieSession ?? { userId: actor.id, role: actor.role };
  // Beide Rechte-Achsen wie in requireAuth/applyRoleModuleAccess; ohne Angabe
  // unbeschraenkt, damit die uebrigen Faelle unveraendert laufen.
  req.sessionModuleAccess = actor.moduleAccess ?? null;
  req.authScopes = actor.scopes ?? null;
  // Runs right after the first synchronous part of the route, while a password is hashed.
  const { meanwhile } = /** @type {any} */ (actor);
  if (meanwhile) setImmediate(meanwhile);
  next();
});
// Der echte Praefix aus server/index.js samt zentralem Fehlerhandler: validateRequest()
// liest die Operation aus `req.baseUrl` (#2810).
app.use('/api/v1/split-expenses', splitRouter);
app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}/api/v1/split-expenses`)));

async function call(method, path, { actor: a, body } = {}) {
  if (a) actor = a;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* leer */ }
  return { status: res.status, body: json };
}

/**
 * PUT /expenses/:id nimmt die ganze Ausgabe (#2810). Ergaenzt, was ein Rumpf
 * dieser Datei weglaesst, um genau den Wert, fuer den das Weglassen bis v2.93
 * stand: keine Notiz, kein Kurs, umgerechnet = eingegeben, `equal`, heute.
 * @param {Record<string, any>} body
 */
const whole = (body) => ({
  description: null, converted_amount: null, converted_currency: body.currency ?? 'EUR', exchange_snapshot: null,
  split_method: 'equal', expense_date: '', ...body,
});

// Salden eines Nutzers in einer Gruppe abrufen (Map user_id -> net_minor).
async function netByUser(groupId, viewer = { id: OWNER, role: 'member' }) {
  const { body } = await call('GET', `/groups/${groupId}/balances`, { actor: viewer });
  const map = new Map();
  for (const row of body.data.balances) map.set(row.user_id, row.net_minor);
  return map;
}

// --------------------------------------------------------------------------
// Gemeinsamer Fixture-Aufbau: eine Gruppe mit Owner + Manager + Mitglied.
// --------------------------------------------------------------------------
let GROUP;
test('setup: Owner legt Gruppe an und fügt Manager (admin) + Mitglied (guest) hinzu', async () => {
  const created = await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'WG-Kasse', type: 'household', default_currency: 'EUR' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.member_role, 'owner');
  GROUP = created.body.data.id;

  const addMgr = await call('POST', `/groups/${GROUP}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: MGR, role: 'admin' } });
  assert.equal(addMgr.status, 201);
  assert.equal(addMgr.body.data.role, 'admin');

  const addMem = await call('POST', `/groups/${GROUP}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: MEM, role: 'guest' } });
  assert.equal(addMem.status, 201);
  assert.equal(addMem.body.data.role, 'guest');
});

// --------------------------------------------------------------------------
// Autorisierung: requireGroupAccess
// --------------------------------------------------------------------------
test('requireGroupAccess: Aussenstehender bekommt 404 auf Gruppen-Endpunkte', async () => {
  const r = await call('GET', `/groups/${GROUP}/members`, { actor: { id: OUTSIDER, role: 'member' } });
  assert.equal(r.status, 404);
});

test('requireGroupAccess: Mitglied hat Lesezugriff', async () => {
  const r = await call('GET', `/groups/${GROUP}/members`, { actor: { id: MEM, role: 'member' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 3);
});

test('requireGroupAccess: System-Admin ohne Mitgliedschaft hat Zugriff (bewusster Bypass)', async () => {
  const r = await call('GET', `/groups/${GROUP}/members`, { actor: { id: ADMIN, role: 'admin' } });
  assert.equal(r.status, 200);
});

test('requireGroupAccess: Token eines Aussenstehenden neben einer Admin-Sitzung bekommt 404, die Admin-Sitzung allein 200', async () => {
  const withToken = await call('GET', `/groups/${GROUP}/members`, {
    actor: { id: OUTSIDER, role: 'member', cookieSession: { userId: ADMIN, role: 'admin' } },
  });
  assert.equal(withToken.status, 404, 'der Bypass urteilt nach der Rolle des Token-Subjekts');
  const adminOnly = await call('GET', `/groups/${GROUP}/members`, { actor: { id: ADMIN, role: 'admin' } });
  assert.equal(adminOnly.status, 200);
});

// --------------------------------------------------------------------------
// Autorisierung: canManageGroup
// --------------------------------------------------------------------------
test('canManageGroup: einfaches Mitglied (guest-Rolle) darf Gruppe nicht ändern -> 403', async () => {
  const r = await call('PATCH', `/groups/${GROUP}`, { actor: { id: MEM, role: 'member' }, body: { name: 'Hijack' } });
  assert.equal(r.status, 403);
});

test('canManageGroup: In-Gruppen-Admin darf Gruppe ändern', async () => {
  const r = await call('PATCH', `/groups/${GROUP}`, { actor: { id: MGR, role: 'member' }, body: { name: 'WG-Kasse 2' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.name, 'WG-Kasse 2');
});

test('canManageGroup: einfaches Mitglied darf keine Mitglieder aufnehmen -> 403', async () => {
  const r = await call('POST', `/groups/${GROUP}/members`, { actor: { id: MEM, role: 'member' }, body: { user_id: OUTSIDER, role: 'guest' } });
  assert.equal(r.status, 403);
});

test('Owner kann nicht entfernt werden -> 400', async () => {
  const r = await call('DELETE', `/groups/${GROUP}/members/${OWNER}`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(r.status, 400);
});

// --------------------------------------------------------------------------
// Geld: Ausgabe -> Salden (Ledger netto null, korrekte Schuldverteilung)
// --------------------------------------------------------------------------
let EXPENSE;
test('Ausgabe (equal, 30.00 EUR, 3 Teilnehmer): Zahler +20.00, je Teilnehmer -10.00', async () => {
  const r = await call('POST', `/groups/${GROUP}/expenses`, {
    actor: { id: OWNER, role: 'member' },
    body: { title: 'Einkauf', amount: '30.00', currency: 'EUR', split_method: 'equal', payer_id: OWNER, participants: [OWNER, MGR, MEM], expense_date: '2026-05-10' },
  });
  assert.equal(r.status, 201);
  EXPENSE = r.body.data.id;

  const net = await netByUser(GROUP);
  assert.equal(net.get(OWNER), 2000, 'Zahler netto +2000 minor');
  assert.equal(net.get(MGR), -1000);
  assert.equal(net.get(MEM), -1000);
  // Ledger summiert über alle Nutzer zu null.
  const total = [...net.values()].reduce((a, b) => a + b, 0);
  assert.equal(total, 0, 'Ledger netto null');
});

test('Ausgabe-Validierung: Nicht-Mitglied als Zahler -> 400', async () => {
  const r = await call('POST', `/groups/${GROUP}/expenses`, {
    actor: { id: OWNER, role: 'member' },
    body: { title: 'X', amount: '5.00', currency: 'EUR', split_method: 'equal', payer_id: OUTSIDER, participants: [OWNER] },
  });
  assert.equal(r.status, 400);
});

test('Ausgabe-Autorisierung: fremdes Mitglied (nicht Ersteller/Manager) darf nicht löschen -> 403', async () => {
  const r = await call('DELETE', `/expenses/${EXPENSE}`, { actor: { id: MEM, role: 'member' } });
  assert.equal(r.status, 403);
});

test('loadExpense-Sichtbarkeit: Aussenstehender sieht Ausgabe nicht -> 404', async () => {
  const r = await call('PUT', `/expenses/${EXPENSE}`, { actor: { id: OUTSIDER, role: 'member' }, body: whole({ title: 'Y', amount: '1.00', currency: 'EUR' }) });
  assert.equal(r.status, 404);
});

// Der PUT prueft die Mitgliedschaft von Zahler und Beteiligten wie der POST
// (GHSA-4p5w-5346-8598): vorher liess sich einer Person, die nie in der Gruppe
// war, eine Schuld zuschreiben, die sie nirgends sieht.
test('PUT /expenses/:id — Nicht-Mitglied als Zahler oder Beteiligter -> 400, Salden unveraendert', async () => {
  const before = await netByUser(GROUP);
  const payer = await call('PUT', `/expenses/${EXPENSE}`, {
    actor: { id: OWNER, role: 'member' },
    body: whole({ title: 'Einkauf', amount: '30.00', currency: 'EUR', split_method: 'equal', payer_id: OUTSIDER, participants: [OWNER, MGR], expense_date: '2026-05-10' }),
  });
  assert.equal(payer.status, 400, `erwartet 400, bekommen ${payer.status}`);
  const participant = await call('PUT', `/expenses/${EXPENSE}`, {
    actor: { id: OWNER, role: 'member' },
    body: whole({ title: 'Einkauf', amount: '30.00', currency: 'EUR', split_method: 'equal', payer_id: OWNER, participants: [OWNER, OUTSIDER], expense_date: '2026-05-10' }),
  });
  assert.equal(participant.status, 400, `erwartet 400, bekommen ${participant.status}`);
  const after = await netByUser(GROUP);
  assert.deepEqual([...after.entries()], [...before.entries()], 'kein Saldo fuer den Aussenstehenden, keine Verschiebung');
  assert.equal(after.has(OUTSIDER), false);
});

// --------------------------------------------------------------------------
// Geld: Edit ersetzt Splits ohne Doppelbuchung
// --------------------------------------------------------------------------
test('Edit der Ausgabe auf 60.00: Salden verdoppeln sich, keine Ledger-Doppelbuchung', async () => {
  const r = await call('PUT', `/expenses/${EXPENSE}`, {
    actor: { id: OWNER, role: 'member' },
    body: whole({ title: 'Einkauf', amount: '60.00', currency: 'EUR', split_method: 'equal', payer_id: OWNER, participants: [OWNER, MGR, MEM], expense_date: '2026-05-10' }),
  });
  assert.equal(r.status, 200);
  const net = await netByUser(GROUP);
  assert.equal(net.get(OWNER), 4000, 'Zahler +40.00 nach Edit (nicht +60.00 durch Doppelbuchung)');
  assert.equal(net.get(MGR), -2000);
  assert.equal(net.get(MEM), -2000);
});

// --------------------------------------------------------------------------
// Geld: Settlement bewegt Salden korrekt
// --------------------------------------------------------------------------
test('Settlement: MGR zahlt 20.00 an OWNER -> MGR ausgeglichen, OWNER-Saldo sinkt', async () => {
  const r = await call('POST', `/groups/${GROUP}/settlements`, {
    actor: { id: OWNER, role: 'member' },
    body: { payer_id: MGR, payee_id: OWNER, amount: '20.00', currency: 'EUR' },
  });
  assert.equal(r.status, 201);
  const net = await netByUser(GROUP);
  assert.equal(net.has(MGR), false, 'MGR ausgeglichen (aus Salden gefiltert)');
  assert.equal(net.get(OWNER), 2000, 'OWNER von +40.00 auf +20.00');
  assert.equal(net.get(MEM), -2000);
});

test('Settlement-Validierung: identische Nutzer -> 400', async () => {
  const r = await call('POST', `/groups/${GROUP}/settlements`, { actor: { id: OWNER, role: 'member' }, body: { payer_id: OWNER, payee_id: OWNER, amount: '5.00' } });
  assert.equal(r.status, 400);
});

test('Settlement-Validierung: Nicht-Mitglied -> 400', async () => {
  const r = await call('POST', `/groups/${GROUP}/settlements`, { actor: { id: OWNER, role: 'member' }, body: { payer_id: OUTSIDER, payee_id: OWNER, amount: '5.00' } });
  assert.equal(r.status, 400);
});

// --------------------------------------------------------------------------
// Geld: Delete bucht eine Gegenbuchung (#1382)
// --------------------------------------------------------------------------
test('Delete der Ausgabe hebt ihre Buchung per Gegenbuchung auf (Rest = nur Settlement)', async () => {
  const r = await call('DELETE', `/expenses/${EXPENSE}`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(r.status, 200);
  const net = await netByUser(GROUP);
  // Nach Wegfall der 60.00-Ausgabe bleibt nur die Settlement-Buchung:
  // MGR +2000, OWNER -2000 (MEM war nur an der Ausgabe beteiligt -> 0, gefiltert).
  assert.equal(net.get(MGR), 2000);
  assert.equal(net.get(OWNER), -2000);
  assert.equal(net.has(MEM), false);
});

test('Gruppe mit Finanzhistorie kann nicht gelöscht werden -> 409 (archivieren)', async () => {
  const r = await call('DELETE', `/groups/${GROUP}`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(r.status, 409);
  assert.equal(r.body.reason, 'split_group_has_history');
});

// --------------------------------------------------------------------------
// Gast-Confinement (split_expense_guest_users)
// --------------------------------------------------------------------------
let GUEST_GROUP, GUEST_ID;
test('Gast-Anlage: Owner erzeugt confined Gast in eigener Gruppe', async () => {
  const g = await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'Reise', type: 'travel' } });
  GUEST_GROUP = g.body.data.id;
  const guest = await call('POST', `/groups/${GUEST_GROUP}/guests`, {
    actor: { id: OWNER, role: 'member' },
    body: { display_name: 'Gast Gustav', password: 'supersecret', family_role: 'other' },
  });
  assert.equal(guest.status, 201);
  GUEST_ID = guest.body.data.id;
});

test('Gast-Anlage-Validierung: Passwort < 8 Zeichen -> 400', async () => {
  const r = await call('POST', `/groups/${GUEST_GROUP}/guests`, { actor: { id: OWNER, role: 'member' }, body: { display_name: 'Kurz', password: 'short' } });
  assert.equal(r.status, 400);
});

test('Gast sieht nur seine eigene Gruppe', async () => {
  const r = await call('GET', '/groups', { actor: { id: GUEST_ID, role: 'member' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].id, GUEST_GROUP);
});

test('Gast hat keinen Zugriff auf fremde Gruppe -> 404', async () => {
  const r = await call('GET', `/groups/${GROUP}/members`, { actor: { id: GUEST_ID, role: 'member' } });
  assert.equal(r.status, 404);
});

test('Gast darf keine Gruppe anlegen -> 403', async () => {
  const r = await call('POST', '/groups', { actor: { id: GUEST_ID, role: 'member' }, body: { name: 'Heimlich' } });
  assert.equal(r.status, 403);
});

// --------------------------------------------------------------------------
// Metadaten + Gast-Varianten (uniqueUsername, syncGuestArtifacts-Birthday)
// --------------------------------------------------------------------------
test('GET /meta liefert Enum-Listen + Default-Währung', async () => {
  const r = await call('GET', '/meta', { actor: { id: OWNER, role: 'member' } });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.data.currencies) && r.body.data.currencies.includes('EUR'));
  assert.ok(r.body.data.currencies.includes('MYR'));
  assert.ok(r.body.data.split_methods.includes('equal'));
  assert.ok(r.body.data.frequencies.includes('monthly'));
  assert.equal(typeof r.body.data.default_currency, 'string');
});

test('Gast-Anlage mit explizitem Username + Geburtsdatum legt Kontakt + Geburtstag an', async () => {
  const r = await call('POST', `/groups/${GUEST_GROUP}/guests`, {
    actor: { id: OWNER, role: 'member' },
    body: { display_name: 'Gast Greta', password: 'supersecret', username: 'greta.custom', birth_date: '1985-03-03' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.username, 'greta.custom');
  const newId = r.body.data.id;
  // syncGuestArtifacts: Kontakt- und Geburtstags-Artefakt am neuen Nutzer.
  const contact = db.prepare('SELECT * FROM contacts WHERE family_user_id = ?').get(newId);
  assert.ok(contact, 'Kontakt-Artefakt angelegt');
  const bday = db.prepare('SELECT * FROM birthdays WHERE family_user_id = ?').get(newId);
  assert.ok(bday, 'Geburtstags-Artefakt angelegt');
  assert.equal(bday.birth_date, '1985-03-03');
});

test('Gast-Anlage mit bereits vergebenem Username -> 409', async () => {
  const r = await call('POST', `/groups/${GUEST_GROUP}/guests`, {
    actor: { id: OWNER, role: 'member' },
    body: { display_name: 'Kollision', password: 'supersecret', username: 'greta.custom' },
  });
  assert.equal(r.status, 409);
});

test('Gast-Anlage: gespiegelter Kontakt traegt den Kategorie-Key misc (#1140)', async () => {
  const r = await call('POST', `/groups/${GUEST_GROUP}/guests`, {
    actor: { id: OWNER, role: 'member' },
    body: { display_name: 'Gast Milo', password: 'supersecret' },
  });
  assert.equal(r.status, 201);
  // syncGuestArtifacts schrieb frueher das deutsche Literal 'Sonstiges' - kein
  // Key in contact_categories, die UI zeigte es unuebersetzt an (#1140). Der
  // Spiegel-Kontakt muss den stabilen Key 'misc' tragen.
  const contact = db.prepare('SELECT category FROM contacts WHERE family_user_id = ?').get(r.body.data.id);
  assert.ok(contact, 'Kontakt-Artefakt angelegt');
  assert.equal(contact.category, 'misc', 'gespiegelter Gast-Kontakt nutzt den stabilen Key misc');
});

// --------------------------------------------------------------------------
// Betriebsgruppe OPS: Liste, Filter, Kommentare, Aktivität, Suche, Dashboard
// --------------------------------------------------------------------------
let OPS, OPS_E1;
test('setup OPS: Gruppe mit Owner + Manager + Mitglied + zwei Ausgaben', async () => {
  const g = await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'Ops-Kasse', type: 'general', default_currency: 'EUR' } });
  OPS = g.body.data.id;
  await call('POST', `/groups/${OPS}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: MGR, role: 'admin' } });
  await call('POST', `/groups/${OPS}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: MEM, role: 'guest' } });

  const e1 = await call('POST', `/groups/${OPS}/expenses`, {
    actor: { id: OWNER, role: 'member' },
    body: { title: 'Supermarkt', description: 'Wocheneinkauf', amount: '30.00', currency: 'EUR', split_method: 'equal', category: 'groceries', payer_id: OWNER, participants: [OWNER, MGR, MEM], expense_date: '2026-05-10' },
  });
  assert.equal(e1.status, 201);
  OPS_E1 = e1.body.data.id;

  // Ausgabe mit Fremdwährung (converted_amount) + Beleg-Anhang.
  const doc = db.prepare(`
    INSERT INTO family_documents (name, original_name, mime_type, file_size, content_data, created_by)
    VALUES ('Beleg', 'beleg.pdf', 'application/pdf', 10, x'255044', ?)
  `).run(OWNER).lastInsertRowid;
  const e2 = await call('POST', `/groups/${OPS}/expenses`, {
    actor: { id: OWNER, role: 'member' },
    body: { title: 'Hotel', amount: '110.00', currency: 'USD', converted_amount: '100.00', converted_currency: 'EUR', split_method: 'equal', category: 'travel', payer_id: MGR, participants: [OWNER, MGR], attachment_document_ids: [doc], expense_date: '2026-05-11' },
  });
  assert.equal(e2.status, 201);
  assert.equal(e2.body.data.attachments.length, 1, 'Beleg-Anhang serialisiert');
  assert.equal(e2.body.data.currency, 'USD');
  assert.equal(e2.body.data.converted_currency, 'EUR');
});

test('GET /groups/:id/expenses listet Ausgaben mit Pagination + Splits', async () => {
  const r = await call('GET', `/groups/${OPS}/expenses`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 2);
  assert.equal(r.body.pagination.has_more, false);
  const supermarkt = r.body.data.find((e) => e.title === 'Supermarkt');
  assert.equal(supermarkt.splits.length, 3, 'Splits per Batch geladen');
});

test('GET /groups/:id/expenses: q-Filter grenzt auf Titel/Beschreibung ein', async () => {
  const r = await call('GET', `/groups/${OPS}/expenses?q=Hotel`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].title, 'Hotel');
});

test('GET /groups/:id/expenses: category-Filter + limit/offset-Pagination', async () => {
  const cat = await call('GET', `/groups/${OPS}/expenses?category=groceries`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(cat.body.data.length, 1);
  assert.equal(cat.body.data[0].category, 'groceries');
  const paged = await call('GET', `/groups/${OPS}/expenses?limit=1&offset=0`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(paged.body.data.length, 1);
  assert.equal(paged.body.pagination.has_more, true, 'weitere Seite vorhanden');
  const rec = await call('GET', `/groups/${OPS}/expenses?recurring=1`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(rec.body.data.length, 0, 'keine Ausgabe hat eine Wiederholungsregel');
});

// #2108: Offset-Seiten ueber Ausgaben DERSELBEN Sekunde. `created_at` ist
// sekundengenau; ohne `id` als letzten Schluessel ist die Reihenfolge dort
// unbestimmt, und eine Seite kann eine Ausgabe doppeln oder auslassen. Die
// Zeitstempel werden per SQL gleichgezogen - so schreibt eine nachholende
// Serie oder ein Import.
test('GET /groups/:id/expenses: Seiten ueber dieselbe Sekunde ohne Doppel und Luecke, Reihenfolge id absteigend', async () => {
  const owner = { id: OWNER, role: 'member' };
  const created = await call('POST', '/groups', { actor: owner, body: { name: 'Seiten-Kasse', type: 'household', default_currency: 'EUR' } });
  const gid = created.body.data.id;
  const ids = [];
  for (let i = 0; i < 7; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const e = await call('POST', `/groups/${gid}/expenses`, {
      actor: owner,
      body: { title: `Gleiche Sekunde ${i}`, amount: '5.00', split_method: 'equal', category: 'general', payer_id: OWNER, participants: [OWNER], expense_date: '2026-04-02' },
    });
    assert.equal(e.status, 201, JSON.stringify(e.body));
    ids.push(e.body.data.id);
  }
  db.prepare("UPDATE expenses SET created_at = '2026-04-02 08:00:00' WHERE group_id = ?").run(gid);

  const seiten = [];
  for (let offset = 0; offset < 7; offset += 3) {
    // eslint-disable-next-line no-await-in-loop
    const r = await call('GET', `/groups/${gid}/expenses?limit=3&offset=${offset}`, { actor: owner });
    assert.equal(r.status, 200);
    seiten.push(r.body);
  }
  const gesehen = seiten.flatMap((seite) => seite.data.map((e) => e.id));
  assert.equal(new Set(gesehen).size, gesehen.length, 'keine Ausgabe auf zwei Seiten');
  assert.deepEqual(gesehen, [...ids].sort((a, b) => b - a), 'alle sieben, innerhalb der Sekunde die juengste id zuerst');
  assert.deepEqual(seiten.map((seite) => seite.pagination.has_more), [true, true, false]);
});

test('GET /groups/:id/expenses: Cursor blaettert ohne Luecke, auch wenn zwischen zwei Seiten oben geloescht wird', async () => {
  const owner = { id: OWNER, role: 'member' };
  const created = await call('POST', '/groups', { actor: owner, body: { name: 'Cursor-Kasse', type: 'household', default_currency: 'EUR' } });
  const gid = created.body.data.id;
  const ids = [];
  for (let i = 0; i < 7; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const e = await call('POST', `/groups/${gid}/expenses`, {
      actor: owner,
      body: { title: `Cursor ${i}`, amount: '2.00', split_method: 'equal', category: 'general', payer_id: OWNER, participants: [OWNER], expense_date: '2026-04-04' },
    });
    ids.push(e.body.data.id);
  }
  db.prepare("UPDATE expenses SET created_at = '2026-04-04T08:00:00Z' WHERE group_id = ?").run(gid);
  const absteigend = [...ids].sort((a, b) => b - a);

  const erste = await call('GET', `/groups/${gid}/expenses?limit=3`, { actor: owner });
  assert.deepEqual(erste.body.data.map((e) => e.id), absteigend.slice(0, 3));
  assert.deepEqual(erste.body.pagination.next_cursor, { before_date: '2026-04-04', before_at: '2026-04-04T08:00:00Z', before_id: absteigend[2] });
  // Zwischen den Seiten loescht jemand die oberste Ausgabe. Mit offset=3 begaenne
  // die naechste Seite eine Zeile zu spaet und liesse absteigend[3] aus.
  const weg = await call('DELETE', `/expenses/${absteigend[0]}`, { actor: owner });
  assert.equal(weg.status, 200);
  const gesehen = erste.body.data.map((e) => e.id);
  let cursor = erste.body.pagination.next_cursor;
  while (cursor) {
    const q = new URLSearchParams({ limit: '3', before_date: cursor.before_date, before_at: cursor.before_at, before_id: String(cursor.before_id) });
    // eslint-disable-next-line no-await-in-loop
    const r = await call('GET', `/groups/${gid}/expenses?${q}`, { actor: owner });
    assert.equal(r.status, 200);
    assert.equal(r.body.pagination.offset, undefined, 'mit Cursor kein offset in der Antwort');
    gesehen.push(...r.body.data.map((e) => e.id));
    cursor = r.body.pagination.next_cursor;
  }
  assert.deepEqual(gesehen, absteigend, 'alle sieben genau einmal - die geloeschte nur von der ersten Seite');

  const halb = await call('GET', `/groups/${gid}/expenses?before_id=${absteigend[2]}`, { actor: owner });
  assert.equal(halb.status, 400, 'ein halber Cursor ist 400');
  const beides = await call('GET', `/groups/${gid}/expenses?offset=3&before_date=2026-04-04&before_at=2026-04-04T08:00:00Z&before_id=${absteigend[2]}`, { actor: owner });
  assert.equal(beides.status, 400, 'Cursor und offset zusammen sind 400');
  const ohne = await call('GET', `/groups/${gid}/expenses?limit=3&offset=3`, { actor: owner });
  assert.equal(ohne.body.pagination.offset, 3, 'offset bleibt fuer /api/v1 erhalten');
});

test('GET /groups/:id/expenses: has_more ist bei genau `limit` Ausgaben false (keine leere Extraseite)', async () => {
  const owner = { id: OWNER, role: 'member' };
  const created = await call('POST', '/groups', { actor: owner, body: { name: 'Genau-Kasse', type: 'household', default_currency: 'EUR' } });
  const gid = created.body.data.id;
  for (let i = 0; i < 3; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const e = await call('POST', `/groups/${gid}/expenses`, {
      actor: owner,
      body: { title: `Genau ${i}`, amount: '1.00', split_method: 'equal', category: 'general', payer_id: OWNER, participants: [OWNER], expense_date: '2026-04-03' },
    });
    assert.equal(e.status, 201);
  }
  const genau = await call('GET', `/groups/${gid}/expenses?limit=3`, { actor: owner });
  assert.equal(genau.body.data.length, 3);
  assert.equal(genau.body.pagination.has_more, false, 'drei von drei: nichts mehr dahinter');
  const knapp = await call('GET', `/groups/${gid}/expenses?limit=2`, { actor: owner });
  assert.equal(knapp.body.data.length, 2, 'die Zusatzzeile fuer has_more geht nicht mit in die Antwort');
  assert.equal(knapp.body.pagination.has_more, true);
});

test('member-candidates: Owner 200, Gast 403, Aussenstehender 404', async () => {
  const ok = await call('GET', `/groups/${OPS}/member-candidates`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray(ok.body.data));
  const guest = await call('GET', `/groups/${GUEST_GROUP}/member-candidates`, { actor: { id: GUEST_ID, role: 'member' } });
  assert.equal(guest.status, 403);
  const outsider = await call('GET', `/groups/${OPS}/member-candidates`, { actor: { id: OUTSIDER, role: 'member' } });
  assert.equal(outsider.status, 404);
});

test('POST /expenses/:id/comments: Erfolg + leerer Kommentar 400', async () => {
  const ok = await call('POST', `/expenses/${OPS_E1}/comments`, { actor: { id: MEM, role: 'member' }, body: { comment: 'Passt so.' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.comment, 'Passt so.');
  const bad = await call('POST', `/expenses/${OPS_E1}/comments`, { actor: { id: OWNER, role: 'member' }, body: { comment: '' } });
  assert.equal(bad.status, 400);
});

test('loadExpense: System-Admin ohne Mitgliedschaft darf kommentieren (bewusster Bypass)', async () => {
  const r = await call('POST', `/expenses/${OPS_E1}/comments`, { actor: { id: ADMIN, role: 'admin' }, body: { comment: 'Admin-Notiz' } });
  assert.equal(r.status, 201);
});

test('GET /groups/:id/activity liefert Aktivitäts-Log mit geparster Metadata', async () => {
  const r = await call('GET', `/groups/${OPS}/activity`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(r.status, 200);
  assert.ok(r.body.data.length >= 3, 'Gruppen-/Mitglieder-/Ausgaben-Ereignisse');
  const created = r.body.data.find((a) => a.type === 'expense_created');
  assert.ok(created.metadata && typeof created.metadata === 'object', 'Metadata als Objekt geparst');
});

test('GET /search findet Gruppe, Ausgabe und Person', async () => {
  const r = await call('GET', `/search?q=Supermarkt`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.expenses.length, 1);
  assert.equal(r.body.data.expenses[0].title, 'Supermarkt');
  const grp = await call('GET', `/search?q=Ops-Kasse`, { actor: { id: OWNER, role: 'member' } });
  assert.ok(grp.body.data.groups.some((g) => g.id === OPS));
  const ppl = await call('GET', `/search?q=MGR`, { actor: { id: OWNER, role: 'member' } });
  assert.ok(ppl.body.data.people.some((p) => p.id === MGR));
});

test('GET /search: Gast bleibt auf eigene Gruppe eingeschränkt', async () => {
  const r = await call('GET', `/search?q=`, { actor: { id: GUEST_ID, role: 'member' } });
  assert.equal(r.status, 200);
  assert.ok(r.body.data.groups.every((g) => g.id === GUEST_GROUP), 'nur eigene Gruppe sichtbar');
});

test('GET /dashboard aggregiert Salden, Gruppen und jüngste Ausgaben', async () => {
  const r = await call('GET', '/dashboard', { actor: { id: OWNER, role: 'member' } });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.data.total_owed));
  assert.ok(Array.isArray(r.body.data.total_owing));
  assert.ok(Array.isArray(r.body.data.groups));
  assert.ok(r.body.data.recent_expenses.some((e) => e.title === 'Supermarkt'));
});

// --------------------------------------------------------------------------
// Wiederkehrende Ausgaben (recurring): CRUD + Pause-Autorisierung
// --------------------------------------------------------------------------
let OPS_REC;
test('GET /dashboard: Gast bleibt auf eigene Gruppe eingeschränkt', async () => {
  const r = await call('GET', '/dashboard', { actor: { id: GUEST_ID, role: 'member' } });
  assert.equal(r.status, 200);
  assert.ok(r.body.data.groups.every((g) => g.id === GUEST_GROUP), 'nur eigene Gruppe im Gast-Dashboard');
});

test('GET /groups/:id/recurring ist zunächst leer', async () => {
  const r = await call('GET', `/groups/${OPS}/recurring`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 0);
});

test('POST /groups/:id/recurring: Anlage + ungültige Frequenz 400', async () => {
  const bad = await call('POST', `/groups/${OPS}/recurring`, {
    actor: { id: OWNER, role: 'member' },
    body: { title: 'Miete', amount: '900.00', currency: 'EUR', frequency: 'daily', next_run_date: '2026-06-01', payer_id: OWNER, participants: [OWNER, MGR] },
  });
  assert.equal(bad.status, 400);
  const ok = await call('POST', `/groups/${OPS}/recurring`, {
    actor: { id: OWNER, role: 'member' },
    body: { title: 'Miete', amount: '900.00', currency: 'EUR', frequency: 'monthly', next_run_date: '2026-06-01', payer_id: OWNER, participants: [OWNER, MGR] },
  });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.frequency, 'monthly');
  OPS_REC = ok.body.data.id;
  const list = await call('GET', `/groups/${OPS}/recurring`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(list.body.data.length, 1);
});

test('POST /recurring/:id/pause: Toggle pausiert und reaktiviert', async () => {
  const paused = await call('POST', `/recurring/${OPS_REC}/pause`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(paused.status, 200);
  assert.ok(paused.body.data.paused_at, 'pausiert');
  const resumed = await call('POST', `/recurring/${OPS_REC}/pause`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.data.paused_at, null, 'reaktiviert');
});

test('POST /recurring/:id/pause: unbekannte ID -> 404', async () => {
  const r = await call('POST', '/recurring/999999/pause', { actor: { id: OWNER, role: 'member' } });
  assert.equal(r.status, 404);
});

test('POST /recurring/:id/pause: Nicht-Ersteller ohne Manage-Recht -> 403', async () => {
  const r = await call('POST', `/recurring/${OPS_REC}/pause`, { actor: { id: MEM, role: 'member' } });
  assert.equal(r.status, 403);
});

// --------------------------------------------------------------------------
// Mitglied via Kontakt (userFromContact) inkl. eindeutiger Username-Vergabe
// --------------------------------------------------------------------------
test('POST members via contact_id: neuer Nutzer, Kontakt verknüpft, Username eindeutig', async () => {
  // Kontaktname kollidiert bewusst mit bestehendem Username 'owner'.
  const contactId = db.prepare(`INSERT INTO contacts (name, category) VALUES ('owner', 'Sonstiges')`).run().lastInsertRowid;
  const r = await call('POST', `/groups/${OPS}/members`, { actor: { id: OWNER, role: 'member' }, body: { contact_id: contactId, role: 'guest' } });
  assert.equal(r.status, 201);
  const created = db.prepare('SELECT username FROM users WHERE id = ?').get(r.body.data.user_id);
  assert.equal(created.username, 'owner.2', 'Kollision mit bestehendem Username aufgelöst');
  const linked = db.prepare('SELECT family_user_id FROM contacts WHERE id = ?').get(contactId);
  assert.equal(linked.family_user_id, r.body.data.user_id, 'Kontakt mit neuem Nutzer verknüpft');
});

test('POST members via contact_id: bereits verknüpfter Kontakt nutzt bestehenden Nutzer', async () => {
  const contactId = db.prepare(`INSERT INTO contacts (name, category, family_user_id) VALUES ('Verknuepft', 'Sonstiges', ?)`).run(OUTSIDER).lastInsertRowid;
  const before = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const r = await call('POST', `/groups/${OPS}/members`, { actor: { id: OWNER, role: 'member' }, body: { contact_id: contactId, role: 'guest' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.user_id, OUTSIDER, 'bestehender Nutzer aus Kontakt übernommen');
  const after = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  assert.equal(after, before, 'kein neuer Nutzer angelegt');
});

test('POST members via contact_id mit Geburtstag: erzeugt Nutzer + Geburtstags-Artefakt', async () => {
  const contactId = db.prepare(`INSERT INTO contacts (name, category, phone, birthday) VALUES ('Bday Kontakt', 'Sonstiges', '0170', '1992-07-07')`).run().lastInsertRowid;
  const r = await call('POST', `/groups/${OPS}/members`, { actor: { id: OWNER, role: 'member' }, body: { contact_id: contactId, role: 'guest' } });
  assert.equal(r.status, 201);
  const bday = db.prepare('SELECT birth_date FROM birthdays WHERE family_user_id = ?').get(r.body.data.user_id);
  assert.ok(bday, 'Geburtstag aus Kontakt übernommen');
  assert.equal(bday.birth_date, '1992-07-07');
});

// #2095: ein Kontakt ohne Jahr bleibt ohne Jahr, wenn er Gast wird, und die
// Kandidatenliste traegt die Marke als Boolean (Codex-Befund auf #2111).
test('POST members via contact_id ohne Jahr: der Gast-Geburtstag bleibt ohne Jahr', async () => {
  const contactId = db.prepare(`INSERT INTO contacts (name, category, birthday, birthday_year_unknown) VALUES ('Jahrlos Kontakt', 'Sonstiges', '2000-08-09', 1)`).run().lastInsertRowid;
  const candidates = await call('GET', `/groups/${OPS}/member-candidates`, { actor: { id: OWNER, role: 'member' } });
  const candidate = candidates.body.data.find((row) => row.source === 'contact' && row.contact_id === contactId);
  assert.equal(candidate.birth_year_unknown, true);
  assert.equal(candidates.body.data.filter((row) => row.source === 'user').every((row) => typeof row.birth_year_unknown === 'boolean'), true);

  const r = await call('POST', `/groups/${OPS}/members`, { actor: { id: OWNER, role: 'member' }, body: { contact_id: contactId, role: 'guest' } });
  assert.equal(r.status, 201);
  const bday = db.prepare('SELECT birth_date, year_unknown FROM birthdays WHERE family_user_id = ?').get(r.body.data.user_id);
  assert.deepEqual({ ...bday }, { birth_date: '2000-08-09', year_unknown: 1 });
});

// Der Kontakt ist Quelldatum aus `contacts`: ohne dessen Leserecht (Mitglied
// oder Token) antwortet die Route wie bei einer unbekannten ID und legt
// nichts an - sonst verriete der angelegte Gast Name, Telefon und E-Mail. Ein
// freier Kontakt braucht dazu das Schreibrecht, weil er verknuepft wird.
test('POST members via contact_id: ohne Kontaktrecht 404 wie eine unbekannte ID, nichts angelegt', async () => {
  const frei = db.prepare(`INSERT INTO contacts (name, category, phone, email) VALUES ('Geheim Kontakt', 'Sonstiges', '0171', 'geheim@example.test')`).run().lastInsertRowid;
  const verknuepft = db.prepare(`INSERT INTO contacts (name, category, family_user_id) VALUES ('Geheim Verknuepft', 'Sonstiges', ?)`).run(mkUser('geheim.verknuepft')).lastInsertRowid;
  const users = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const members = () => db.prepare('SELECT COUNT(*) AS n FROM expense_group_members WHERE group_id = ?').get(OPS).n;

  const unbekannt = await call('POST', `/groups/${OPS}/members`, { actor: { id: OWNER, role: 'member' }, body: { contact_id: 999999, role: 'guest' } });
  assert.equal(unbekannt.status, 404, 'eine unbekannte Kontakt-ID ist 404, kein 500');

  const vorherNutzer = users();
  const vorherMitglieder = members();
  for (const actor of [
    { id: OWNER, role: 'member', moduleAccess: { contacts: 'none' } },
    { id: OWNER, role: 'member', scopes: ['budget:write'] },
  ]) {
    for (const contactId of [frei, verknuepft]) {
      const r = await call('POST', `/groups/${OPS}/members`, { actor, body: { contact_id: contactId, role: 'guest' } });
      assert.equal(r.status, 404, 'dieselbe Antwort wie bei einer unbekannten ID');
      assert.equal(r.body.error, unbekannt.body.error, 'auch derselbe Text');
    }
  }
  assert.equal(users(), vorherNutzer, 'kein Gastnutzer angelegt');
  assert.equal(members(), vorherMitglieder, 'kein Mitglied hinzugefuegt');
  assert.equal(db.prepare('SELECT family_user_id FROM contacts WHERE id = ?').get(frei).family_user_id, null, 'Kontakt nicht verknuepft');

  // Ein FREIER Kontakt wird beim Hinzufuegen beschrieben: er bekommt ein
  // Konto (`family_user_id`), und Name, Telefon und E-Mail werden danach aus
  // dem Konto gespiegelt. Das ist ein Schreibvorgang in `contacts` und braucht
  // dessen Schreibrecht; ein schon verknuepfter Kontakt wird nur gelesen.
  const kontakt = () => db.prepare('SELECT name, category, phone, email, family_user_id FROM contacts WHERE id = ?').get(frei);
  const vorherKontakt = kontakt();
  for (const actor of [
    { id: OWNER, role: 'member', moduleAccess: { contacts: 'read' } },
    { id: OWNER, role: 'member', scopes: ['budget:write', 'contacts:read'] },
  ]) {
    const lesend = await call('POST', `/groups/${OPS}/members`, { actor, body: { contact_id: frei, role: 'guest' } });
    assert.equal(lesend.status, 403, 'contacts: read beschreibt keinen freien Kontakt');
  }
  assert.deepEqual(kontakt(), vorherKontakt, 'der Kontakt ist unveraendert');
  assert.equal(users(), vorherNutzer, 'kein Gastnutzer angelegt');
  assert.equal(members(), vorherMitglieder, 'kein Mitglied hinzugefuegt');

  const verknuepftLesend = await call('POST', `/groups/${OPS}/members`, {
    actor: { id: OWNER, role: 'member', moduleAccess: { contacts: 'read' } }, body: { contact_id: verknuepft, role: 'guest' },
  });
  assert.equal(verknuepftLesend.status, 201, 'ein verknuepfter Kontakt wird nur gelesen: read reicht');

  const schreibend = await call('POST', `/groups/${OPS}/members`, {
    actor: { id: OWNER, role: 'member', moduleAccess: { contacts: 'write' } }, body: { contact_id: frei, role: 'guest' },
  });
  assert.equal(schreibend.status, 201, 'contacts: write verknuepft den freien Kontakt');
  assert.ok(kontakt().family_user_id, 'jetzt mit Konto');
});

// Der Passwort-Hash ist der einzige asynchrone Schritt. Liegt er zwischen dem
// Lesen des Kontakts und dem Schreiben des Gastes, legen zwei gleichzeitige
// Anfragen zwei Gaeste fuer denselben Kontakt an.
test('POST members via contact_id: zwei gleichzeitige Anfragen legen EINEN Gast an', async () => {
  const contactId = db.prepare(`INSERT INTO contacts (name, category) VALUES ('Parallel Kontakt', 'Sonstiges')`).run().lastInsertRowid;
  const before = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const body = { contact_id: contactId, role: 'guest' };
  const actor = { id: OWNER, role: 'member' };
  const [a, b] = await Promise.all([
    call('POST', `/groups/${OPS}/members`, { actor, body }),
    call('POST', `/groups/${OPS}/members`, { actor, body }),
  ]);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal(a.body.data.user_id, b.body.data.user_id, 'beide Antworten nennen denselben Gast');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, before + 1, 'genau ein neuer Nutzer');
});

// WAEHREND DES HASHES AENDERT SICH DIE WELT. Der Passwort-Hash ist der einzige
// asynchrone Schritt der Route; alles, worauf geschrieben wird - Gruppe,
// Verwalterrecht, Kontakt -, muss NACH ihm noch einmal gelesen werden, in
// derselben synchronen Transaktion wie das Schreiben. Sonst bleibt ein Gast
// ohne Gruppe zurueck oder ein entzogenes Recht schreibt trotzdem.
// Der Eingriff laeuft GENAU beim Start des Hashes: `crypto.argon2` wird fuer
// einen Aufruf umhuellt (server/utils/password.js liest die Methode erst beim
// Aufruf vom geteilten Modulobjekt). Kein Timer - ein langsamer Runner liefe
// sonst still vor der Vorpruefung in den Eingriff und maesse die Vorpruefung
// statt der Neupruefung. Dass der Eingriff lief, prueft die Naht selbst.
async function duringHash(action, request) {
  const original = crypto.argon2;
  let ran = false;
  crypto.argon2 = function hashWithIntervention(...args) {
    crypto.argon2 = original;
    ran = true;
    action();
    return original.apply(this, args);
  };
  try {
    return await request();
  } finally {
    crypto.argon2 = original;
    assert.ok(ran, 'der Eingriff lief waehrend des Hashes');
  }
}

test('POST members via contact_id: Gruppe waehrend des Hashes geloescht -> 404, kein verwaister Gast', async () => {
  const g = (await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'Verschwindet', type: 'household', default_currency: 'EUR' } })).body.data.id;
  const contactId = db.prepare(`INSERT INTO contacts (name, category) VALUES ('Hash Kontakt Gruppe', 'Sonstiges')`).run().lastInsertRowid;
  const before = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const r = await duringHash(
    () => db.prepare('DELETE FROM expense_groups WHERE id = ?').run(g),
    () => call('POST', `/groups/${g}/members`, { actor: { id: OWNER, role: 'member' }, body: { contact_id: contactId, role: 'guest' } }),
  );
  assert.equal(r.status, 404, 'die Gruppe gibt es nicht mehr');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, before, 'kein Gastnutzer ohne Gruppe');
  assert.equal(db.prepare('SELECT family_user_id FROM contacts WHERE id = ?').get(contactId).family_user_id, null, 'Kontakt nicht verknuepft');
});

test('POST members via contact_id: Verwalterrecht waehrend des Hashes entzogen -> 403, nichts angelegt', async () => {
  const g = (await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'Entzogen', type: 'household', default_currency: 'EUR' } })).body.data.id;
  assert.equal((await call('POST', `/groups/${g}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: MGR, role: 'admin' } })).status, 201);
  const contactId = db.prepare(`INSERT INTO contacts (name, category) VALUES ('Hash Kontakt Recht', 'Sonstiges')`).run().lastInsertRowid;
  const before = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const r = await duringHash(
    () => db.prepare("UPDATE expense_group_members SET role = 'guest' WHERE group_id = ? AND user_id = ?").run(g, MGR),
    () => call('POST', `/groups/${g}/members`, { actor: { id: MGR, role: 'member' }, body: { contact_id: contactId, role: 'guest' } }),
  );
  assert.equal(r.status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, before, 'kein Gastnutzer');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM expense_group_members WHERE group_id = ?').get(g).n, 2, 'keine neue Mitgliedschaft');
});

test('POST guests: Gruppe waehrend des Hashes geloescht -> 404, kein verwaister Gast', async () => {
  const g = (await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'Verschwindet Gast', type: 'household', default_currency: 'EUR' } })).body.data.id;
  const before = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const r = await duringHash(
    () => db.prepare('DELETE FROM expense_groups WHERE id = ?').run(g),
    () => call('POST', `/groups/${g}/guests`, { actor: { id: OWNER, role: 'member' }, body: { display_name: 'Waise', password: 'geheim12345' } }),
  );
  assert.equal(r.status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, before, 'kein Gastnutzer ohne Gruppe');
});

test('POST guests: zwei gleichzeitige Anfragen mit demselben Benutzernamen -> 201 und 409', async () => {
  const body = { display_name: 'Zwilling', username: 'zwilling.gast', password: 'geheim12345' };
  const actor = { id: OWNER, role: 'member' };
  const results = await Promise.all([
    call('POST', `/groups/${GROUP}/guests`, { actor, body }),
    call('POST', `/groups/${GROUP}/guests`, { actor, body }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409], 'der zweite ist ein Konflikt, kein Serverfehler');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'zwilling.gast'").get().n, 1);
});

test('POST members: user_id noch contact_id -> 400', async () => {
  const r = await call('POST', `/groups/${OPS}/members`, { actor: { id: OWNER, role: 'member' }, body: { role: 'guest' } });
  assert.equal(r.status, 400);
});

// --------------------------------------------------------------------------
// Mitglied entfernen, Archivieren, leere Gruppe löschen
// --------------------------------------------------------------------------
test('DELETE member: erfolgreiche Entfernung + unbekanntes Mitglied 404', async () => {
  const g = await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'Remove-Test' } });
  const rg = g.body.data.id;
  await call('POST', `/groups/${rg}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: OUTSIDER, role: 'guest' } });
  const del = await call('DELETE', `/groups/${rg}/members/${OUTSIDER}`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(del.status, 200);
  assert.equal(db.prepare('SELECT 1 FROM expense_group_members WHERE group_id = ? AND user_id = ?').get(rg, OUTSIDER), undefined);
  const missing = await call('DELETE', `/groups/${rg}/members/${OUTSIDER}`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(missing.status, 404);
});

test('POST /groups/:id/archive: Mitglied 403, Owner 200 -> Gruppe archiviert', async () => {
  const g = await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'Archiv-Test' } });
  const ag = g.body.data.id;
  await call('POST', `/groups/${ag}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: MEM, role: 'guest' } });
  const denied = await call('POST', `/groups/${ag}/archive`, { actor: { id: MEM, role: 'member' } });
  assert.equal(denied.status, 403);
  const ok = await call('POST', `/groups/${ag}/archive`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(ok.status, 200);
  const archived = await call('GET', '/groups?status=archived', { actor: { id: OWNER, role: 'member' } });
  assert.ok(archived.body.data.some((x) => x.id === ag));
});

test('POST /groups/:id/unarchive: Mitglied 403, Owner 200 -> Gruppe wieder aktiv (#574)', async () => {
  const g = await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'Unarchiv-Test' } });
  const ug = g.body.data.id;
  await call('POST', `/groups/${ug}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: MEM, role: 'guest' } });
  await call('POST', `/groups/${ug}/archive`, { actor: { id: OWNER, role: 'member' } });

  const denied = await call('POST', `/groups/${ug}/unarchive`, { actor: { id: MEM, role: 'member' } });
  assert.equal(denied.status, 403);
  const stillArchived = db.prepare('SELECT status FROM expense_groups WHERE id = ?').get(ug);
  assert.equal(stillArchived.status, 'archived');

  const ok = await call('POST', `/groups/${ug}/unarchive`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(ok.status, 200);
  const row = db.prepare('SELECT status, archived_at FROM expense_groups WHERE id = ?').get(ug);
  assert.equal(row.status, 'active');
  assert.equal(row.archived_at, null, 'archived_at wird beim Wiederherstellen geleert');

  const active = await call('GET', '/groups', { actor: { id: OWNER, role: 'member' } });
  assert.ok(active.body.data.some((x) => x.id === ug), 'Gruppe steht wieder in der aktiven Liste');
  const archived = await call('GET', '/groups?status=archived', { actor: { id: OWNER, role: 'member' } });
  assert.ok(!archived.body.data.some((x) => x.id === ug), 'und nicht mehr im Archiv');
  const logged = db.prepare("SELECT 1 FROM expense_activity WHERE group_id = ? AND type = 'group_unarchived'").get(ug);
  assert.ok(logged, 'Wiederherstellen landet im Aktivitätsverlauf');
});

test('POST /groups/:id/unarchive: Aussenstehender bekommt 404 (kein Gruppen-Leak)', async () => {
  const g = await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'Unarchiv-Fremd' } });
  const fg = g.body.data.id;
  await call('POST', `/groups/${fg}/archive`, { actor: { id: OWNER, role: 'member' } });
  const r = await call('POST', `/groups/${fg}/unarchive`, { actor: { id: OUTSIDER, role: 'member' } });
  assert.equal(r.status, 404);
  assert.equal(db.prepare('SELECT status FROM expense_groups WHERE id = ?').get(fg).status, 'archived');
});

test('DELETE /groups/:id: Gruppe ohne Finanzhistorie wird gelöscht', async () => {
  const g = await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'Leer-Test' } });
  const eg = g.body.data.id;
  const del = await call('DELETE', `/groups/${eg}`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(del.status, 200);
  assert.equal(db.prepare('SELECT 1 FROM expense_groups WHERE id = ?').get(eg), undefined);
});

// --------------------------------------------------------------------------
// Standard-Aufteilung pro Gruppe (#517)
// --------------------------------------------------------------------------
let DGROUP;
test('split-defaults setup: Gruppe mit percentage-Default anlegen, Mitglieder hinzufügen', async () => {
  const g = await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'Splitdefault', default_split_method: 'percentage' } });
  assert.equal(g.status, 201);
  assert.equal(g.body.data.default_split_method, 'percentage', 'Methode wird beim Anlegen übernommen');
  assert.equal(g.body.data.default_split_config ?? null, null, 'ohne weitere Mitglieder noch keine Config');
  DGROUP = g.body.data.id;
  await call('POST', `/groups/${DGROUP}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: MGR, role: 'admin' } });
  await call('POST', `/groups/${DGROUP}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: MEM, role: 'guest' } });
});

test('split-defaults: percentage-Werte pro Mitglied werden gespeichert und zurückgegeben', async () => {
  const r = await call('PATCH', `/groups/${DGROUP}`, {
    actor: { id: OWNER, role: 'member' },
    body: { default_split_method: 'percentage', default_split_config: [{ user_id: OWNER, percentage: '60' }, { user_id: MGR, percentage: '40' }] },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.default_split_method, 'percentage');
  assert.deepEqual(JSON.parse(r.body.data.default_split_config), [{ user_id: OWNER, percentage: '60' }, { user_id: MGR, percentage: '40' }]);
});

test('split-defaults: Nicht-Mitglieder und ungültige Werte werden verworfen (keine 100%-Pflicht)', async () => {
  const r = await call('PATCH', `/groups/${DGROUP}`, {
    actor: { id: OWNER, role: 'member' },
    body: { default_split_method: 'percentage', default_split_config: [
      { user_id: OWNER, percentage: '70' },
      { user_id: OUTSIDER, percentage: '30' }, // kein Mitglied -> raus
      { user_id: MGR, percentage: 'abc' },     // ungültiges Format -> raus
    ] },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(r.body.data.default_split_config), [{ user_id: OWNER, percentage: '70' }]);
});

test('split-defaults: shares-Default nimmt nur positive Ganzzahlen', async () => {
  const r = await call('PATCH', `/groups/${DGROUP}`, {
    actor: { id: OWNER, role: 'member' },
    body: { default_split_method: 'shares', default_split_config: [{ user_id: OWNER, shares: 2 }, { user_id: MGR, shares: 1 }, { user_id: MEM, shares: 0 }] },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.default_split_method, 'shares');
  assert.deepEqual(JSON.parse(r.body.data.default_split_config), [{ user_id: OWNER, shares: 2 }, { user_id: MGR, shares: 1 }]);
});

test('split-defaults: Wechsel auf equal löscht die Config', async () => {
  const r = await call('PATCH', `/groups/${DGROUP}`, { actor: { id: OWNER, role: 'member' }, body: { default_split_method: 'equal' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.default_split_method, 'equal');
  assert.equal(r.body.data.default_split_config ?? null, null);
});

test('split-defaults: PATCH ohne Default-Felder lässt bestehende Aufteilung unangetastet', async () => {
  await call('PATCH', `/groups/${DGROUP}`, { actor: { id: OWNER, role: 'member' }, body: { default_split_method: 'percentage', default_split_config: [{ user_id: OWNER, percentage: '50' }, { user_id: MGR, percentage: '50' }] } });
  const r = await call('PATCH', `/groups/${DGROUP}`, { actor: { id: OWNER, role: 'member' }, body: { name: 'Splitdefault 2' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.name, 'Splitdefault 2');
  assert.equal(r.body.data.default_split_method, 'percentage');
  assert.deepEqual(JSON.parse(r.body.data.default_split_config), [{ user_id: OWNER, percentage: '50' }, { user_id: MGR, percentage: '50' }]);
});

test('split-defaults: Guest darf Defaults nicht ändern -> 403', async () => {
  const r = await call('PATCH', `/groups/${DGROUP}`, { actor: { id: MEM, role: 'member' }, body: { default_split_method: 'equal' } });
  assert.equal(r.status, 403);
});

// --------------------------------------------------------------------------
// Verwaister Gast: die Gruppe verschwindet, das Confinement nicht
//
// split_expense_guest_users trägt zwei Aussagen: DASS ein Konto beschränkt ist
// (Existenz der Zeile - genau das fragt der Guard in server/index.js ab) und
// WORAUF (group_id). Das CASCADE aus Migration v40 nahm beim Löschen der
// Gruppe die ganze Zeile mit, der users-Eintrag blieb: aus dem Gast wurde ein
// haushaltsweit berechtigtes Konto. Migration 124 stellt das auf SET NULL um,
// die Routen lesen group_id IS NULL als "keine Gruppe", nicht als "frei".
// --------------------------------------------------------------------------
let ORPHAN_GROUP, ORPHAN_ID, SIDE_GROUP, SIDE_EXPENSE;
test('setup verwaister Gast: Gast in leerer Gruppe, zusätzlich Mitglied einer zweiten Gruppe', async () => {
  const g = await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'Wochenendtrip', type: 'travel' } });
  ORPHAN_GROUP = g.body.data.id;
  const guest = await call('POST', `/groups/${ORPHAN_GROUP}/guests`, {
    actor: { id: OWNER, role: 'member' },
    body: { display_name: 'Gast Orphan', password: 'supersecret', family_role: 'other' },
  });
  assert.equal(guest.status, 201);
  ORPHAN_ID = guest.body.data.id;

  // Zweite Gruppe mit Finanzhistorie, in der der Gast Mitglied wird. Erst so
  // wird sichtbar, ob das Confinement nach dem Löschen noch greift - ohne
  // Mitgliedschaft würde schon die Mitglieder-Prüfung alles abfangen.
  const side = await call('POST', '/groups', { actor: { id: OWNER, role: 'member' }, body: { name: 'Nebenkasse', type: 'general', default_currency: 'EUR' } });
  SIDE_GROUP = side.body.data.id;
  await call('POST', `/groups/${SIDE_GROUP}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: ORPHAN_ID, role: 'guest' } });
  const e = await call('POST', `/groups/${SIDE_GROUP}/expenses`, {
    actor: { id: OWNER, role: 'member' },
    body: { title: 'Nebenkassen-Beleg', amount: '20.00', currency: 'EUR', split_method: 'equal', category: 'general', payer_id: OWNER, participants: [OWNER, ORPHAN_ID], expense_date: '2026-05-20' },
  });
  assert.equal(e.status, 201);
  SIDE_EXPENSE = e.body.data.id;
});

test('Gast mit Gruppe erreicht die fremde Ausgabe nicht per ID', async () => {
  // /expenses/:id hängt nicht an requireGroupAccess, sondern an der
  // Mitgliedschaft - lesend, kommentierend und schreibend.
  const guest = { id: ORPHAN_ID, role: 'member' };
  const comment = await call('POST', `/expenses/${SIDE_EXPENSE}/comments`, { actor: guest, body: { comment: 'mitgelesen' } });
  assert.equal(comment.status, 404);
  const put = await call('PUT', `/expenses/${SIDE_EXPENSE}`, { actor: guest, body: whole({ title: 'umbenannt', amount: '1.00', currency: 'EUR' }) });
  assert.equal(put.status, 404);
  const del = await call('DELETE', `/expenses/${SIDE_EXPENSE}`, { actor: guest });
  assert.equal(del.status, 404);
  // Gegenprobe: Der Owner kommt weiterhin heran.
  const owner = await call('POST', `/expenses/${SIDE_EXPENSE}/comments`, { actor: { id: OWNER, role: 'member' }, body: { comment: 'ok' } });
  assert.equal(owner.status, 201);
});

test('Gast mit Gruppe sieht die fremde Gruppe auch im Dashboard nicht', async () => {
  // Noch vor dem Löschen: Die Mitgliedschaft allein öffnet Salden und Ausgaben
  // der Nebenkasse, das Confinement muss auch hier greifen.
  const r = await call('GET', '/dashboard', { actor: { id: ORPHAN_ID, role: 'member' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.groups.map((g) => g.id), [ORPHAN_GROUP], 'nur die eigene Gruppe');
  // Die einzige Ausgabe und der einzige Ledger-Eintrag des Gasts liegen in der
  // Nebenkasse - beides darf über die Mitgliedschaft nicht durchschlagen.
  assert.deepEqual(r.body.data.recent_expenses, [], 'keine fremden Ausgaben');
  assert.deepEqual(r.body.data.total_owing, [], 'kein Saldo aus der Nebenkasse');
  assert.deepEqual(r.body.data.total_owed, []);
});

test('leere Gast-Gruppe wird gelöscht -> 200', async () => {
  const r = await call('DELETE', `/groups/${ORPHAN_GROUP}`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT 1 FROM expense_groups WHERE id = ?').get(ORPHAN_GROUP), undefined);
});

test('Gruppenlöschung behält die Confinement-Zeile und leert nur die Zuordnung', () => {
  // Genau diese Abfrage fährt der Guard in server/index.js. Fehlt die Zeile,
  // ist das Gast-Login ein normales Haushaltskonto (Rechteausweitung).
  const row = db.prepare('SELECT * FROM split_expense_guest_users WHERE user_id = ?').get(ORPHAN_ID);
  assert.ok(row, 'Gast bleibt als Gast eingetragen');
  assert.equal(row.group_id, null, 'nur die Gruppenzuordnung fällt weg');
});

test('access_scope des verwaisten Gasts bleibt split_guest', () => {
  // Spiegelt USER_PUBLIC_COLUMNS aus server/auth.js (auch von routes/permissions.js genutzt).
  const scope = db.prepare(`
    SELECT CASE WHEN EXISTS (
      SELECT 1 FROM split_expense_guest_users sg WHERE sg.user_id = users.id
    ) THEN 'split_guest' ELSE 'family' END AS access_scope
    FROM users WHERE id = ?
  `).get(ORPHAN_ID);
  assert.equal(scope.access_scope, 'split_guest');
});

test('verwaister Gast erreicht die zweite Gruppe nicht, obwohl er Mitglied ist -> 404', async () => {
  const r = await call('GET', `/groups/${SIDE_GROUP}/members`, { actor: { id: ORPHAN_ID, role: 'member' } });
  assert.equal(r.status, 404);
});

test('verwaister Gast sieht keine Gruppen und kein Dashboard', async () => {
  const groups = await call('GET', '/groups', { actor: { id: ORPHAN_ID, role: 'member' } });
  assert.equal(groups.status, 200);
  assert.deepEqual(groups.body.data, []);
  const dash = await call('GET', '/dashboard', { actor: { id: ORPHAN_ID, role: 'member' } });
  assert.equal(dash.status, 200);
  assert.deepEqual(dash.body.data.groups, []);
  // Salden und jüngste Ausgaben hängen an der Mitgliedschaft, nicht an der
  // Gruppenliste - ohne eigenen Filter blieben sie sichtbar.
  assert.deepEqual(dash.body.data.recent_expenses, [], 'keine Ausgaben');
  assert.deepEqual(dash.body.data.total_owing, [], 'keine offenen Schulden');
  assert.deepEqual(dash.body.data.total_owed, [], 'keine offenen Forderungen');
});

test('verwaister Gast: Suche liefert nichts (kein Fallback auf "unbeschränkt")', async () => {
  const r = await call('GET', '/search?q=', { actor: { id: ORPHAN_ID, role: 'member' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.groups, [], 'keine Gruppen');
  assert.deepEqual(r.body.data.expenses, [], 'keine Ausgaben');
  assert.deepEqual(r.body.data.people, [], 'keine Personen');
  // Gegenprobe: Für den Owner findet dieselbe Suche die Nebenkasse sehr wohl.
  const owner = await call('GET', '/search?q=Nebenkassen', { actor: { id: OWNER, role: 'member' } });
  assert.ok(owner.body.data.expenses.some((e) => e.title === 'Nebenkassen-Beleg'), 'Owner sieht den Beleg');
});

test('verwaister Gast darf weiterhin keine Gruppe anlegen -> 403', async () => {
  const r = await call('POST', '/groups', { actor: { id: ORPHAN_ID, role: 'member' }, body: { name: 'Freigeschaltet?' } });
  assert.equal(r.status, 403);
});

// --------------------------------------------------------------------------
// member-candidates liest Kontakte und Geburtstage: die Felder folgen deren
// Leserecht (Kontakte = `contacts`, Geburtstage = `calendar`), auf beiden
// Achsen. Die Route bleibt offen - die Auswahl der Haushaltsmitglieder
// braucht nur Name und ID.
// --------------------------------------------------------------------------
test('member-candidates: Kontakt- und Geburtstagsfelder folgen dem Leserecht', async () => {
  db.prepare("UPDATE contacts SET family_user_id = NULL WHERE family_user_id = ?").run(OWNER);
  db.prepare(`INSERT INTO contacts (name, phone, email, family_user_id) VALUES ('Owner Kontakt', '+49 111', 'owner@example.test', ?)`).run(OWNER);
  db.prepare(`INSERT INTO contacts (name, phone, email, birthday) VALUES ('Nachbarin Kandidat', '+49 222', 'nachbarin@example.test', '1980-05-06')`).run();
  db.prepare(`INSERT INTO birthdays (name, birth_date, created_by, family_user_id) VALUES ('Owner', '1975-01-02', ?, ?)`).run(OWNER, OWNER);

  const path = `/groups/${GROUP}/member-candidates`;
  const owner = (rows) => rows.find((r) => r.source === 'user' && r.user_id === OWNER);
  const nachbarin = (rows) => rows.find((r) => r.source === 'contact' && r.display_name === 'Nachbarin Kandidat');

  // Vorbedingung: mit allen Rechten stehen die Felder da, sonst misst der Rest nichts.
  const voll = await call('GET', path, { actor: { id: OWNER, role: 'member' } });
  assert.equal(voll.status, 200);
  assert.equal(owner(voll.body.data).phone, '+49 111');
  assert.equal(owner(voll.body.data).email, 'owner@example.test');
  assert.equal(owner(voll.body.data).birth_date, '1975-01-02');
  assert.equal(nachbarin(voll.body.data)?.email, 'nachbarin@example.test');

  const ohneKontakte = await call('GET', path, { actor: { id: OWNER, role: 'member', moduleAccess: { contacts: 'none' } } });
  assert.equal(ohneKontakte.status, 200, 'die Auswahl der Haushaltsmitglieder bleibt');
  assert.equal(owner(ohneKontakte.body.data).display_name, 'OWNER');
  assert.equal(owner(ohneKontakte.body.data).phone, null, 'keine Telefonnummer ohne contacts');
  assert.equal(owner(ohneKontakte.body.data).email, null, 'keine E-Mail ohne contacts');
  assert.equal(owner(ohneKontakte.body.data).birth_date, '1975-01-02', 'der Geburtstag haengt am Kalender, nicht an contacts');
  assert.equal(ohneKontakte.body.data.some((r) => r.source === 'contact'), false, 'keine Kontakte als Kandidaten');

  const ohneKalender = await call('GET', path, { actor: { id: OWNER, role: 'member', moduleAccess: { calendar: 'none' } } });
  assert.equal(owner(ohneKalender.body.data).birth_date, null, 'kein Geburtstag ohne calendar');
  assert.equal(owner(ohneKalender.body.data).phone, '+49 111', 'Kontaktfelder bleiben mit contacts');
  assert.equal(nachbarin(ohneKalender.body.data)?.birth_date, '1980-05-06', 'der Geburtstag eines Kontakts ist Kontaktdatum');

  const lesend = await call('GET', path, { actor: { id: OWNER, role: 'member', moduleAccess: { contacts: 'read', calendar: 'read' } } });
  assert.equal(owner(lesend.body.data).phone, '+49 111', 'read reicht');
  assert.equal(owner(lesend.body.data).birth_date, '1975-01-02');
  assert.equal(lesend.body.data.some((r) => r.source === 'contact'), false,
    'freie Kontakte nur mit Schreibrecht: hinzufuegen verknuepft sie');

  const token = await call('GET', path, { actor: { id: OWNER, role: 'member', scopes: ['budget:write'] } });
  assert.equal(token.status, 200);
  assert.equal(owner(token.body.data).phone, null, 'Token ohne contacts:read');
  assert.equal(owner(token.body.data).email, null);
  assert.equal(owner(token.body.data).birth_date, null, 'Token ohne calendar:read');
  assert.equal(token.body.data.some((r) => r.source === 'contact'), false);
});

test('negative und Minus-Null-Betraege: 400 mit der Regel im Klartext, nichts wird gespeichert (#1607)', async () => {
  // Das Schema haelt negative Betraege seit jeher ab (CHECK an expenses,
  // expense_splits, settlements) - gespeichert wurde also nie einer. Die Antwort
  // war aber der rohe SQLite-Text ("CHECK constraint failed: ..."), und "-0" kam
  // an der Null-Pruefung vorbei: als Genau-Anteil wurde es als Anteil 0
  // gespeichert, obwohl "0" abgelehnt wird.
  const owner = { id: OWNER, role: 'member' };
  const zaehle = () => db.prepare('SELECT (SELECT COUNT(*) FROM expenses) AS e, (SELECT COUNT(*) FROM settlements) AS s, (SELECT COUNT(*) FROM expense_ledger_entries) AS l').get();
  const vorher = zaehle();
  const ausgabe = (extra) => call('POST', `/groups/${GROUP}/expenses`, {
    actor: owner, body: { title: 'Probe', amount: '10.00', payer_id: OWNER, participants: [OWNER, MEM], ...extra },
  });
  const genau = (a, b) => ausgabe({ split_method: 'exact', splits: [{ user_id: OWNER, amount: a }, { user_id: MEM, amount: b }] });
  const zahlung = (amount) => call('POST', `/groups/${GROUP}/settlements`, { actor: owner, body: { payer_id: MEM, payee_id: OWNER, amount } });

  for (const [name, antwort, regel] of [
    ['Genau-Anteil -5 / 15', await genau('-5', '15'), /^split amount must be greater than zero\.$/],
    ['Genau-Anteil -0 / 10', await genau('-0', '10'), /^split amount must be greater than zero\.$/],
    ['Genau-Anteil 0 / 10', await genau('0', '10'), /^split amount must be greater than zero\.$/],
    ['Gesamtbetrag -10', await ausgabe({ amount: '-10.00' }), /^amount must be greater than zero\.$/],
    ['Gesamtbetrag -0', await ausgabe({ amount: '-0' }), /^amount must be greater than zero\.$/],
    ['Zahlung -5', await zahlung('-5'), /^amount must be greater than zero\.$/],
    ['Zahlung -0', await zahlung('-0'), /^amount must be greater than zero\.$/],
    ['Prozent -50 / 150', await ausgabe({ split_method: 'percentage', splits: [{ user_id: OWNER, percentage: '-50' }, { user_id: MEM, percentage: '150' }] }), /^Percentages must be decimal strings/],
    ['Anteile -1 / 3', await ausgabe({ split_method: 'shares', splits: [{ user_id: OWNER, shares: -1 }, { user_id: MEM, shares: 3 }] }), /^Shares must be positive integers\.$/],
  ]) {
    assert.equal(antwort.status, 400, name);
    assert.match(antwort.body.error, regel, name);
  }
  assert.deepEqual(zaehle(), vorher, 'keine Ausgabe, keine Zahlung, keine Ledger-Zeile');

  // Gegenprobe: derselbe Aufruf mit gueltigen Genau-Anteilen geht durch.
  const gut = await genau('4', '6');
  assert.equal(gut.status, 201);
  assert.deepEqual(gut.body.data.splits.map((s) => s.amount_minor).sort((x, y) => x - y), [400, 600]);
});

// --------------------------------------------------------------------------
// Serien pruefen ihre Aufteilung beim Anlegen, mit derselben Regel wie eine
// Ausgabe. Bis hierher nahm POST /groups/:id/recurring Zahler, Beteiligte und
// `splits` ungeprueft und schrieb sie in `split_snapshot`; erst der Buchungslauf
// rechnete sie durch `buildSplits`. Eine unerfuellbare Serie liess ihn werfen
// (und mit ihr jede andere faellige Serie der Instanz, denn der Lauf ist EINE
// Transaktion), eine Serie mit einer gruppenfremden Person buchte dieser eine
// Schuld in eine Gruppe, die sie nie gesehen hat.
// --------------------------------------------------------------------------
const serie = (extra, groupId = GROUP) => call('POST', `/groups/${groupId}/recurring`, {
  actor: { id: OWNER, role: 'member' },
  body: { title: 'Strom', amount: '10.00', currency: 'EUR', frequency: 'monthly', next_run_date: '2026-01-15', payer_id: OWNER, participants: [OWNER, MEM], ...extra },
});
const serienZahl = () => db.prepare('SELECT COUNT(*) AS n FROM recurring_expenses').get().n;

test('POST /groups/:id/recurring: ungueltige Aufteilung -> 400, nichts gespeichert', async () => {
  const vorher = serienZahl();
  for (const [name, antwort, regel] of [
    ['Zahler ist kein Mitglied', await serie({ payer_id: OUTSIDER }), /^Payer must be a group member\.$/],
    ['Beteiligter ist kein Mitglied', await serie({ participants: [OWNER, OUTSIDER] }), /^All participants must be group members\.$/],
    ['Beteiligter existiert nicht', await serie({ participants: [OWNER, 999999] }), /^All participants must be group members\.$/],
    ['Beteiligte leer', await serie({ participants: [] }), /^participants must contain at least one member\.$/],
    ['Genau: Summe ungleich Betrag', await serie({ split_method: 'exact', splits: [{ user_id: OWNER, amount: '4.00' }, { user_id: MEM, amount: '5.00' }] }), /^Exact splits must add up to the expense amount\.$/],
    ['Genau: Anteil fehlt', await serie({ split_method: 'exact', splits: [{ user_id: OWNER, amount: '10.00' }] }), /^Each participant needs an exact split amount\.$/],
    // Seit #2810 die Absage des Schemas: ein Betrag als Zahl, `splits` als Text.
    ['Genau: Betrag als Zahl', await serie({ split_method: 'exact', splits: [{ user_id: OWNER, amount: 4 }, { user_id: MEM, amount: 6 }] }), /^The request does not match the documented schema\.$/],
    ['Genau: splits ist kein Array', await serie({ split_method: 'exact', splits: 'alles ich' }), /^The request does not match the documented schema\.$/],
    ['Prozent: Summe 90', await serie({ split_method: 'percentage', splits: [{ user_id: OWNER, percentage: '50' }, { user_id: MEM, percentage: '40' }] }), /^Percentages must add up to 100\.$/],
    ['Prozent: ohne splits', await serie({ split_method: 'percentage' }), /^Percentages must be decimal strings/],
    ['Anteile: 0', await serie({ split_method: 'shares', splits: [{ user_id: OWNER, shares: 0 }, { user_id: MEM, shares: 1 }] }), /^Shares must be positive integers\.$/],
  ]) {
    assert.equal(antwort.status, 400, name);
    assert.match(antwort.body.error, regel, name);
  }
  assert.equal(serienZahl(), vorher, 'keine der abgelehnten Serien liegt in der Tabelle');
});

test('POST /groups/:id/recurring: gespeichert wird die gepruefte Aufteilung, nicht der Request', async () => {
  const r = await serie({
    split_method: 'percentage',
    participants: [String(OWNER), MEM, MEM],
    splits: [
      { user_id: OUTSIDER, percentage: '100' },
      { user_id: OWNER, percentage: '30', amount: '99.00', note: 'x' },
      { user_id: String(MEM), percentage: '70' },
    ],
  });
  assert.equal(r.status, 201);
  const row = db.prepare('SELECT split_method, split_snapshot FROM recurring_expenses WHERE id = ?').get(r.body.data.id);
  assert.equal(row.split_method, 'percentage');
  assert.deepEqual(JSON.parse(row.split_snapshot), {
    participants: [OWNER, MEM],
    splits: [{ user_id: OWNER, percentage: '30' }, { user_id: MEM, percentage: '70' }],
  });
  // Gleichteilung traegt keine Einzelwerte: was mitkommt, wird nicht aufbewahrt.
  const gleich = await serie({ splits: [{ user_id: OUTSIDER, amount: '10.00' }] });
  assert.equal(gleich.status, 201);
  assert.deepEqual(
    JSON.parse(db.prepare('SELECT split_snapshot FROM recurring_expenses WHERE id = ?').get(gleich.body.data.id).split_snapshot),
    { participants: [OWNER, MEM], splits: [] },
  );
});

// #1444: der Buchungslauf schrieb die Ledger-Zeilen mit einem eigenen INSERT.
// Gemessen wird der Lauf selbst gegen dieselbe Ausgabe ueber POST .../expenses -
// aendert sich die Buchungsregel nur auf einer Seite, wird das hier rot.
test('Buchungslauf: eine faellige Serie bucht dieselben Ledger-Zeilen wie POST /expenses', async () => {
  const { processDueRecurringExpenses } = await import('../server/services/split-expenses-scheduler.js');
  const owner = { id: OWNER, role: 'member' };
  const g = await call('POST', '/groups', { actor: owner, body: { name: 'Serienlauf', type: 'household', default_currency: 'EUR' } });
  const gid = g.body.data.id;
  for (const uid of [MGR, MEM]) {
    assert.equal((await call('POST', `/groups/${gid}/members`, { actor: owner, body: { user_id: uid, role: 'guest' } })).status, 201);
  }
  // Alles andere Faellige ruht, damit der Lauf nur diese Gruppe bucht.
  db.prepare('UPDATE recurring_expenses SET paused_at = ? WHERE paused_at IS NULL').run('2026-01-01T00:00:00Z');

  const faelle = [
    { title: 'Gleich', amount: '10.00', split_method: 'equal' },
    { title: 'Genau', amount: '10.00', split_method: 'exact', splits: [{ user_id: OWNER, amount: '1.00' }, { user_id: MGR, amount: '2.50' }, { user_id: MEM, amount: '6.50' }] },
    { title: 'Prozent', amount: '10.01', split_method: 'percentage', splits: [{ user_id: OWNER, percentage: '33.33' }, { user_id: MGR, percentage: '33.33' }, { user_id: MEM, percentage: '33.34' }] },
    { title: 'Anteile', amount: '0.10', split_method: 'shares', splits: [{ user_id: OWNER, shares: 1 }, { user_id: MGR, shares: 1 }, { user_id: MEM, shares: 1 }] },
  ];
  const gemeinsam = { currency: 'EUR', payer_id: MGR, participants: [OWNER, MGR, MEM] };
  for (const fall of faelle) {
    const r = await call('POST', `/groups/${gid}/recurring`, { actor: owner, body: { ...gemeinsam, ...fall, frequency: 'monthly', next_run_date: '2026-01-31' } });
    assert.equal(r.status, 201, fall.title);
    const e = await call('POST', `/groups/${gid}/expenses`, { actor: owner, body: { ...gemeinsam, ...fall, expense_date: '2026-01-31' } });
    assert.equal(e.status, 201, fall.title);
  }

  assert.deepEqual(processDueRecurringExpenses(db, '2026-01-31'), { generated: faelle.length, paused: 0, failed: 0 });

  const zeilen = (where) => db.prepare(`
    SELECT e.title, l.group_id, l.source_type, l.user_id, l.counterparty_id, l.amount_minor, l.currency, l.memo, l.created_by
    FROM expense_ledger_entries l JOIN expenses e ON e.id = l.source_id AND l.source_type IN ('expense', 'expense_reversal')
    WHERE e.group_id = ? AND ${where}
    ORDER BY e.title, l.id
  `).all(gid);
  const vomLauf = zeilen('e.recurring_rule_id IS NOT NULL');
  const vonDerRoute = zeilen('e.recurring_rule_id IS NULL');
  assert.equal(vomLauf.length, faelle.length * 4, 'je Serie eine Zahler-Zeile und drei Anteile');
  assert.deepEqual(vomLauf, vonDerRoute);
  const anteile = (where) => db.prepare(`
    SELECT e.title, s.user_id, s.amount_minor, s.currency
    FROM expense_splits s JOIN expenses e ON e.id = s.expense_id
    WHERE e.group_id = ? AND ${where} ORDER BY e.title, s.id
  `).all(gid);
  assert.deepEqual(anteile('e.recurring_rule_id IS NOT NULL'), anteile('e.recurring_rule_id IS NULL'));

  // Der Lauf hat den Termin weitergestellt und bucht denselben Tag nicht zweimal.
  assert.deepEqual(processDueRecurringExpenses(db, '2026-01-31'), { generated: 0, paused: 0, failed: 0 });
});

// --------------------------------------------------------------------------
// Der Buchungslauf je Serie. Bis hierher buchte er alle faelligen Serien in
// EINER Transaktion: warf eine, war der ganze Lauf zurueckgerollt, kein Termin
// rueckte vor, und der naechste Lauf eine Stunde spaeter scheiterte an derselben
// Serie. Sichtbar war das nur im Serverlog.
// --------------------------------------------------------------------------
async function serienGruppe(name) {
  const owner = { id: OWNER, role: 'member' };
  const g = await call('POST', '/groups', { actor: owner, body: { name, type: 'household', default_currency: 'EUR' } });
  const gid = g.body.data.id;
  for (const uid of [MGR, MEM]) {
    assert.equal((await call('POST', `/groups/${gid}/members`, { actor: owner, body: { user_id: uid, role: 'guest' } })).status, 201);
  }
  // Alles andere Faellige ruht, damit jeder Fall nur seine eigenen Serien sieht.
  db.prepare('UPDATE recurring_expenses SET paused_at = ? WHERE paused_at IS NULL').run('2026-01-01T00:00:00Z');
  return gid;
}
const serieIn = async (gid, extra) => {
  const r = await call('POST', `/groups/${gid}/recurring`, {
    actor: { id: OWNER, role: 'member' },
    body: { title: 'Strom', amount: '9.00', currency: 'EUR', frequency: 'monthly', next_run_date: '2026-03-10', payer_id: OWNER, participants: [OWNER, MGR, MEM], ...extra },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.data.id;
};
const serienStand = (id) => db.prepare('SELECT next_run_date, paused_at FROM recurring_expenses WHERE id = ?').get(id);
const gebucht = (id) => db.prepare('SELECT COUNT(*) AS n FROM expenses WHERE recurring_rule_id = ?').get(id).n;
const autoPausen = (id) => db.prepare("SELECT actor_id, metadata FROM expense_activity WHERE type = 'recurring_auto_paused' AND entity_type = 'recurring_expense' AND entity_id = ?").all(id)
  .map((row) => ({ actor_id: row.actor_id, ...JSON.parse(row.metadata) }));
const { processDueRecurringExpenses: serienLauf } = await import('../server/services/split-expenses-scheduler.js');

test('Buchungslauf: eine unbuchbare Bestandsserie pausiert sich, die gesunde daneben wird gebucht', async () => {
  const gid = await serienGruppe('Lauf-Bestand');
  // Bestand von vor der Pruefung beim Anlegen: die Route nimmt so etwas nicht
  // mehr an, also liegt die Zeile so in der Tabelle, wie der alte POST sie schrieb.
  const kaputt = await serieIn(gid, { title: 'Kaputt', next_run_date: '2026-03-01' });
  db.prepare("UPDATE recurring_expenses SET split_method = 'exact', split_snapshot = ? WHERE id = ?")
    .run(JSON.stringify({ participants: [OWNER, MGR], splits: [{ user_id: OWNER, amount: '1.00' }] }), kaputt);
  const keinJson = await serieIn(gid, { title: 'Kein JSON', next_run_date: '2026-03-02' });
  db.prepare("UPDATE recurring_expenses SET split_snapshot = '{participants' WHERE id = ?").run(keinJson);
  const gesund = await serieIn(gid, { title: 'Gesund' });

  let ergebnis;
  assert.doesNotThrow(() => { ergebnis = serienLauf(db, '2026-03-10'); });
  assert.deepEqual(ergebnis, { generated: 1, paused: 2, failed: 0 });
  assert.equal(gebucht(gesund), 1);
  assert.equal(serienStand(gesund).next_run_date, '2026-04-10');
  assert.equal(serienStand(gesund).paused_at, null);
  for (const [id, title] of [[kaputt, 'Kaputt'], [keinJson, 'Kein JSON']]) {
    assert.equal(gebucht(id), 0, title);
    assert.ok(serienStand(id).paused_at, `${title} ist pausiert`);
    assert.deepEqual(autoPausen(id), [{ actor_id: null, title, reason: 'split_invalid' }], title);
  }
  assert.equal(serienStand(kaputt).next_run_date, '2026-03-01', 'der Termin einer pausierten Serie bleibt stehen');

  // Der Grund steht im Verlauf der Gruppe, den die App zeigt.
  const verlauf = await call('GET', `/groups/${gid}/activity`, { actor: { id: OWNER, role: 'member' } });
  assert.equal(verlauf.body.data.filter((a) => a.type === 'recurring_auto_paused').length, 2);

  // Zweiter Lauf: nichts mehr faellig ausser nichts - er wirft nicht und schreibt keinen zweiten Eintrag.
  assert.deepEqual(serienLauf(db, '2026-03-10'), { generated: 0, paused: 0, failed: 0 });
  assert.equal(autoPausen(kaputt).length, 1);
});

test('Buchungslauf: wer die Gruppe verlassen hat, wird nicht mehr gebucht - die Serie pausiert', async () => {
  const gid = await serienGruppe('Lauf-Austritt');
  const beteiligt = await serieIn(gid, { title: 'Beteiligter geht' });
  const zahlt = await serieIn(gid, { title: 'Zahler geht', payer_id: MGR, participants: [OWNER, MEM] });
  const bleibt = await serieIn(gid, { title: 'Bleibt', participants: [OWNER, MEM] });
  assert.equal((await call('DELETE', `/groups/${gid}/members/${MGR}`, { actor: { id: OWNER, role: 'member' } })).status, 200);
  const ledgerVorher = db.prepare('SELECT COUNT(*) AS n FROM expense_ledger_entries WHERE group_id = ?').get(gid).n;

  assert.deepEqual(serienLauf(db, '2026-03-10'), { generated: 1, paused: 2, failed: 0 });
  assert.equal(gebucht(bleibt), 1);
  for (const [id, title] of [[beteiligt, 'Beteiligter geht'], [zahlt, 'Zahler geht']]) {
    assert.equal(gebucht(id), 0, title);
    assert.ok(serienStand(id).paused_at, title);
    assert.deepEqual(autoPausen(id), [{ actor_id: null, title, reason: 'not_a_member' }], title);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM expense_ledger_entries WHERE group_id = ? AND user_id = ?').get(gid, MGR).n, 0, 'keine Ledger-Zeile fuer die ausgetretene Person');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM expense_ledger_entries WHERE group_id = ?').get(gid).n, ledgerVorher + 3, 'nur die gesunde Serie hat gebucht');

  // Wieder aufgenommen und fortgesetzt, bucht die Serie wieder.
  assert.equal((await call('POST', `/groups/${gid}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: MGR, role: 'guest' } })).status, 201);
  // `missed: 'book'`: der Termin vom 10.03. liegt fuer die echte Uhr in der
  // Vergangenheit, und ohne die Angabe ueberspringt Fortsetzen ihn (#1647).
  assert.equal((await call('POST', `/recurring/${beteiligt}/pause`, { actor: { id: OWNER, role: 'member' }, body: { missed: 'book' } })).body.data.paused_at, null);
  assert.deepEqual(serienLauf(db, '2026-03-10'), { generated: 1, paused: 0, failed: 0 });
  assert.equal(gebucht(beteiligt), 1);
});

test('Buchungslauf: das Konto eines Beteiligten ist geloescht - die Serie pausiert, die andere bucht', async () => {
  const gid = await serienGruppe('Lauf-Konto');
  const weg = mkUser('gleichweg');
  assert.equal((await call('POST', `/groups/${gid}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: weg, role: 'guest' } })).status, 201);
  const mitIhm = await serieIn(gid, { title: 'Mit geloeschtem Konto', participants: [OWNER, weg] });
  const ohneIhn = await serieIn(gid, { title: 'Ohne', participants: [OWNER, MEM] });
  db.prepare('DELETE FROM users WHERE id = ?').run(weg);

  assert.deepEqual(serienLauf(db, '2026-03-10'), { generated: 1, paused: 1, failed: 0 });
  assert.equal(gebucht(ohneIhn), 1);
  assert.equal(gebucht(mitIhm), 0);
  assert.ok(serienStand(mitIhm).paused_at);
  assert.deepEqual(autoPausen(mitIhm), [{ actor_id: null, title: 'Mit geloeschtem Konto', reason: 'not_a_member' }]);
});

test('#3783: a deactivated account gets no new shares - the series pauses and says why, the balances stay', async () => {
  const gid = await serienGruppe('Lauf-Ehemalig');
  const former = mkUser('ehemalig3783');
  assert.equal((await call('POST', `/groups/${gid}/members`, { actor: { id: OWNER, role: 'member' }, body: { user_id: former, role: 'guest' } })).status, 201);
  const shares = await serieIn(gid, { title: 'Shares', participants: [OWNER, former] });
  const pays = await serieIn(gid, { title: 'Pays', payer_id: former, participants: [OWNER] });
  const without = await serieIn(gid, { title: 'Without', participants: [OWNER, MEM] });
  assert.deepEqual(serienLauf(db, '2026-03-10'), { generated: 3, paused: 0, failed: 0 });
  const balance = () => db.prepare('SELECT COUNT(*) AS n, SUM(amount_minor) AS sum FROM expense_ledger_entries WHERE group_id = ? AND user_id = ?').get(gid, former);
  const before = balance();
  assert.ok(before.n > 0);

  // What deactivating leaves: the row in the group stays (#1381).
  db.prepare("UPDATE users SET deactivated_at = '2026-03-20T00:00:00Z' WHERE id = ?").run(former);
  const reasons = Object.fromEntries((await serienListe(gid)).map((/** @type {any} */ row) => [row.title, row.blocked_reason]));
  assert.deepEqual(reasons, { Shares: 'former_member', Pays: 'former_member', Without: null });

  assert.deepEqual(serienLauf(db, '2026-04-10'), { generated: 1, paused: 2, failed: 0 });
  assert.deepEqual([shares, pays, without].map(gebucht), [1, 1, 2]);
  for (const [id, title] of [[shares, 'Shares'], [pays, 'Pays']]) assert.deepEqual(autoPausen(id), [{ actor_id: null, title, reason: 'former_member' }]);
  assert.deepEqual(balance(), before);

  // Taking the person out of the split books it again.
  const actor = { id: OWNER, role: 'member' };
  assert.equal((await call('PUT', `/recurring/${shares}`, { actor, body: { participants: [OWNER, MEM] } })).status, 200);
  assert.equal((await serienListe(gid)).find((/** @type {any} */ row) => row.id === shares).blocked_reason, null);
});

// Die Gegenrichtung: pausiert wird nur, was die SERIE unbuchbar macht. Ein
// Fehler im Code ist keiner davon - er darf nicht als "Serie kaputt" enden und
// damit eine gesunde Serie still abschalten.
test('Buchungslauf: ein Programmierfehler pausiert keine Serie und haelt die naechste nicht auf', async () => {
  const gid = await serienGruppe('Lauf-Codefehler');
  const trifft = await serieIn(gid, { title: 'Trifft den Fehler', next_run_date: '2026-03-01' });
  const danach = await serieIn(gid, { title: 'Danach' });
  const { generateRecurringExpense } = await import('../server/services/split-expenses-scheduler.js');
  const mitFehler = (database, recurring) => {
    if (recurring.id === trifft) return undefined.nichtDa;
    return generateRecurringExpense(database, recurring);
  };

  assert.deepEqual(serienLauf(db, '2026-03-10', mitFehler), { generated: 1, paused: 0, failed: 1 });
  assert.equal(gebucht(danach), 1);
  assert.equal(gebucht(trifft), 0);
  assert.deepEqual(serienStand(trifft), { next_run_date: '2026-03-01', paused_at: null }, 'unpausiert, Termin unveraendert');
  assert.deepEqual(autoPausen(trifft), []);
  // Ohne den Fehler holt der naechste Lauf sie nach.
  assert.deepEqual(serienLauf(db, '2026-03-10'), { generated: 1, paused: 0, failed: 0 });
  assert.equal(gebucht(trifft), 1);
});

// --------------------------------------------------------------------------
// Fortsetzen ueberspringt versaeumte Termine (#1647). Bis hierher loeschte der
// Umschalter nur `paused_at`; `next_run_date` blieb stehen, und der stuendliche
// Lauf buchte je Lauf einen versaeumten Termin mit Originaldatum nach.
//
// Die Uhr steht je Fall fest (nur `Date`, Timer laufen echt weiter, sonst
// haengt fetch), und die Zone des Haushalts ist gesetzt statt geerbt: "heute"
// der Route und "heute" des Laufs kommen beide aus `todayKey(db)`.
// --------------------------------------------------------------------------
const { nextRunNotBefore } = await import('../server/services/split-expenses-scheduler.js');
const { todayKey: haushaltsTag } = await import('../server/utils/timezone.js');
const setzeZone = (zone) => db.prepare("INSERT INTO sync_config (key, value) VALUES ('household_timezone', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(zone);
async function zurZeit(t, iso, zone, fn) {
  const vorher = db.prepare("SELECT value FROM sync_config WHERE key = 'household_timezone'").get()?.value;
  setzeZone(zone);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
  try {
    return await fn();
  } finally {
    t.mock.timers.reset();
    if (vorher) setzeZone(vorher);
    else db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
  }
}
const pausiert = async (gid, extra) => {
  const id = await serieIn(gid, extra);
  assert.ok((await call('POST', `/recurring/${id}/pause`, { actor: { id: OWNER, role: 'member' } })).body.data.paused_at, 'pausiert');
  return id;
};
const setzeFort = (id, body) => call('POST', `/recurring/${id}/pause`, { actor: { id: OWNER, role: 'member' }, body });
const fortgesetzt = (id) => db.prepare("SELECT metadata FROM expense_activity WHERE type = 'recurring_resumed' AND entity_id = ? ORDER BY id").all(id).map((r) => JSON.parse(r.metadata));
// Der Lauf, wie der Scheduler ihn faehrt: ohne Argument, "heute" aus der Zone.
const stuendlich = (mal) => { let n = 0; for (let i = 0; i < mal; i += 1) n += serienLauf(db).generated; return n; };

test('Fortsetzen: sechs versaeumte Monate werden uebersprungen, kein Lauf bucht die Vergangenheit', async (t) => {
  const gid = await serienGruppe('Fortsetzen-Sechs');
  // Faellig am 10. jedes Monats, pausiert seit Maerz, "heute" ist der 20.08.
  const id = await pausiert(gid, { next_run_date: '2026-03-10' });
  await zurZeit(t, '2026-08-20T10:00:00Z', 'Europe/Berlin', async () => {
    const r = await setzeFort(id);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.paused_at, null);
    assert.equal(r.body.data.next_run_date, '2026-09-10', 'naechster Termin im Raster, nicht vergangen');
    assert.ok(r.body.data.next_run_date >= haushaltsTag(db));
    assert.equal(stuendlich(8), 0, 'acht Laeufe buchen nichts fuer die Vergangenheit');
    assert.equal(gebucht(id), 0);
    assert.deepEqual(serienStand(id), { next_run_date: '2026-09-10', paused_at: null });
    // 10.03. bis 10.08. sind sechs Termine.
    assert.deepEqual(fortgesetzt(id), [{ skipped: 6 }]);
  });
  // Am naechsten Termin bucht die Serie wieder, genau einmal und mit diesem Datum.
  await zurZeit(t, '2026-09-10T10:00:00Z', 'Europe/Berlin', async () => {
    assert.equal(stuendlich(3), 1);
    assert.deepEqual(db.prepare('SELECT expense_date FROM expenses WHERE recurring_rule_id = ?').all(id), [{ expense_date: '2026-09-10' }]);
  });
});

test('Fortsetzen mit missed: "book" laesst den Termin stehen, der Lauf holt jeden versaeumten nach', async (t) => {
  const gid = await serienGruppe('Fortsetzen-Book');
  const id = await pausiert(gid, { next_run_date: '2026-03-10' });
  await zurZeit(t, '2026-08-20T10:00:00Z', 'Europe/Berlin', async () => {
    const r = await setzeFort(id, { missed: 'book' });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.next_run_date, '2026-03-10');
    assert.deepEqual(fortgesetzt(id), [{}]);
    assert.equal(stuendlich(8), 6, 'je Lauf ein Termin, bis keiner mehr faellig ist');
    assert.deepEqual(
      db.prepare('SELECT expense_date FROM expenses WHERE recurring_rule_id = ? ORDER BY expense_date').all(id).map((e) => e.expense_date),
      ['2026-03-10', '2026-04-10', '2026-05-10', '2026-06-10', '2026-07-10', '2026-08-10'],
    );
    assert.equal(serienStand(id).next_run_date, '2026-09-10');
  });
});

test('Fortsetzen mit missed: "skip" ist die Vorgabe beim Namen genannt', async (t) => {
  const gid = await serienGruppe('Fortsetzen-Skip');
  const id = await pausiert(gid, { next_run_date: '2026-03-10' });
  await zurZeit(t, '2026-08-20T10:00:00Z', 'Europe/Berlin', async () => {
    assert.equal((await setzeFort(id, { missed: 'skip' })).body.data.next_run_date, '2026-09-10');
  });
});

test('Fortsetzen: ist nichts versaeumt, bleibt der Termin, und ein Termin von heute wird gebucht', async (t) => {
  const gid = await serienGruppe('Fortsetzen-Nichts');
  const kuenftig = await pausiert(gid, { title: 'Kuenftig', next_run_date: '2026-09-10' });
  const heute = await pausiert(gid, { title: 'Heute', next_run_date: '2026-08-20' });
  await zurZeit(t, '2026-08-20T10:00:00Z', 'Europe/Berlin', async () => {
    assert.equal((await setzeFort(kuenftig)).body.data.next_run_date, '2026-09-10');
    assert.equal((await setzeFort(heute)).body.data.next_run_date, '2026-08-20');
    assert.deepEqual(fortgesetzt(kuenftig), [{}]);
    assert.deepEqual(fortgesetzt(heute), [{}]);
    // Der heutige Termin ist faellig, nicht versaeumt.
    assert.equal(stuendlich(2), 1);
    assert.equal(gebucht(heute), 1);
    assert.equal(gebucht(kuenftig), 0);
  });
});

// Das Raster einer Serie ist das, was der LAUF gebucht haette. Eine Monatsserie
// am 31. klemmt in kuerzeren Monaten aufs Monatsende und kehrt auf ihren
// Ankertag zurueck (#1721: 31.01. -> 28.02. -> 31.03.; vorher lief sie auf den
// 03.03. ueber und blieb dort). Gemessen wird gegen den Lauf selbst statt gegen
// eine zweite Rechnung: eine Zwillingsserie, nie pausiert, Tag fuer Tag
// gebucht - wo sie am Ende steht, muss die fortgesetzte auch stehen. Wo das
// Raster selbst liegt, haelt test:split-recurring-anchor.
test('Fortsetzen: eine Monatsserie am 31. landet dort, wo der Lauf sie hingezaehlt haette', async (t) => {
  for (const [frequency, start, jetzt] of [
    ['monthly', '2026-01-31', '2026-08-20T10:00:00Z'],
    ['monthly', '2025-10-31', '2026-08-20T10:00:00Z'],
    ['monthly', '2026-03-10', '2026-08-10T10:00:00Z'],
    ['weekly', '2026-02-27', '2026-08-20T10:00:00Z'],
    ['yearly', '2020-02-29', '2026-08-20T10:00:00Z'],
  ]) {
    const gid = await serienGruppe(`Fortsetzen-Raster-${frequency}-${start}`);
    const zwilling = await serieIn(gid, { title: 'Zwilling', frequency, next_run_date: start });
    const id = await pausiert(gid, { title: 'Pausiert', frequency, next_run_date: start });
    await zurZeit(t, jetzt, 'Europe/Berlin', async () => {
      const gestern = new Date(Date.parse(`${haushaltsTag(db)}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
      // Der Zwilling bucht alles bis gestern; sein naechster Termin ist der
      // erste, der nicht vergangen ist.
      let runden = 0;
      while (serienLauf(db, gestern).generated) runden += 1;
      const r = await setzeFort(id);
      assert.equal(r.body.data.next_run_date, serienStand(zwilling).next_run_date, `${frequency} ab ${start}`);
      assert.ok(r.body.data.next_run_date >= haushaltsTag(db), `${frequency} ab ${start}: nicht vergangen`);
      assert.deepEqual(fortgesetzt(id), [runden ? { skipped: runden } : {}], `${frequency} ab ${start}: Zahl der Termine`);
      assert.equal(gebucht(id), 0);
    });
  }
  // Festgehalten, damit sichtbar bleibt, WAS das Raster am 31. ist.
  assert.deepEqual(nextRunNotBefore('2026-01-31', 'monthly', '2026-08-20', 31), { date: '2026-08-31', skipped: 7 });
  // Ohne Anker klemmt die Serie und bleibt am 28. - kein Monat faellt aus.
  assert.deepEqual(nextRunNotBefore('2026-01-31', 'monthly', '2026-08-20'), { date: '2026-08-28', skipped: 7 });
});

// "Heute" ist der Tag des Haushalts. Beide Faelle liegen so, dass der UTC-Tag
// die andere Antwort gaebe: einmal ist der Haushalt noch am Vortag (Termin von
// heute bleibt und wird gebucht), einmal schon am Folgetag (Termin ist vorbei).
test('Fortsetzen misst am Tag des Haushalts, nicht am UTC-Tag', async (t) => {
  const gid = await serienGruppe('Fortsetzen-Zone');
  const west = await pausiert(gid, { title: 'West', next_run_date: '2026-03-15' });
  const ost = await pausiert(gid, { title: 'Ost', next_run_date: '2026-03-15' });
  // 16.07. 03:00 UTC ist in Los Angeles der 15.07., 20:00: der Termin ist heute.
  await zurZeit(t, '2026-07-16T03:00:00Z', 'America/Los_Angeles', async () => {
    assert.equal(haushaltsTag(db), '2026-07-15');
    assert.equal((await setzeFort(west)).body.data.next_run_date, '2026-07-15');
    assert.deepEqual(fortgesetzt(west), [{ skipped: 4 }]);
    assert.equal(stuendlich(2), 1);
    assert.deepEqual(db.prepare('SELECT expense_date FROM expenses WHERE recurring_rule_id = ?').all(west), [{ expense_date: '2026-07-15' }]);
  });
  db.prepare('UPDATE recurring_expenses SET paused_at = ? WHERE id = ?').run('2026-01-01T00:00:00Z', west);
  // 15.07. 20:00 UTC ist auf Kiritimati der 16.07., 10:00: der Termin ist vorbei.
  await zurZeit(t, '2026-07-15T20:00:00Z', 'Pacific/Kiritimati', async () => {
    assert.equal(haushaltsTag(db), '2026-07-16');
    assert.equal((await setzeFort(ost)).body.data.next_run_date, '2026-08-15');
    assert.deepEqual(fortgesetzt(ost), [{ skipped: 5 }]);
    assert.equal(stuendlich(2), 0);
    assert.equal(gebucht(ost), 0);
  });
});

test('Fortsetzen: unbekannter Wert fuer missed -> 400 mit reason, nichts aendert sich', async (t) => {
  const gid = await serienGruppe('Fortsetzen-400');
  const id = await pausiert(gid, { next_run_date: '2026-03-10' });
  const vorher = serienStand(id);
  await zurZeit(t, '2026-08-20T10:00:00Z', 'Europe/Berlin', async () => {
    for (const missed of ['all', '', 0, true, ['book'], { book: 1 }, 'BOOK']) {
      const r = await setzeFort(id, { missed });
      assert.equal(r.status, 400, JSON.stringify(missed));
      // Seit #2810 die Absage des Schemas (`x-reason` am Feld), derselbe Grund.
      assert.equal(r.body.error, 'The request does not match the documented schema.', JSON.stringify(missed));
      assert.equal(r.body.reason, 'invalid_missed', JSON.stringify(missed));
      assert.equal(r.body.fields[0].path, 'body/missed', JSON.stringify(missed));
    }
    assert.deepEqual(serienStand(id), vorher, 'weiter pausiert, Termin unveraendert');
    assert.deepEqual(fortgesetzt(id), []);
    // `null` ist "keine Angabe", wie ein fehlendes Feld.
    assert.equal((await setzeFort(id, { missed: null })).body.data.next_run_date, '2026-09-10');
    // Die Serie laeuft jetzt wieder, der naechste Aufruf wuerde pausieren. Der
    // Wert wird bei JEDEM Aufruf geprueft, nicht nur beim Fortsetzen: ein
    // Umschalter weiss nicht, was der Aufrufer meinte, und eine Eingabe, die
    // beim Fortsetzen abgelehnt wird, soll beim Pausieren nicht still durchgehen.
    const laufend = serienStand(id);
    const r = await setzeFort(id, { missed: 'all' });
    assert.equal(r.status, 400);
    assert.equal(r.body.reason, 'invalid_missed');
    assert.deepEqual(serienStand(id), laufend, 'nicht pausiert');
  });
});

// --------------------------------------------------------------------------
// Serien sehen, bearbeiten, loeschen (#1647). Bis hierher gab es fuer eine
// Serie nur Anlegen und den Pause-Umschalter: eine automatisch pausierte Serie
// liess sich weder reparieren noch entfernen, ausser in der Datenbank.
// --------------------------------------------------------------------------
const alsOwner = { id: OWNER, role: 'member' };
const serienZeile = (id) => db.prepare('SELECT * FROM recurring_expenses WHERE id = ?').get(id);
const serienListe = async (gid, wer = alsOwner) => (await call('GET', `/groups/${gid}/recurring`, { actor: wer })).body.data;
const GUELTIG = { title: 'Strom', amount: '9.00', currency: 'EUR', frequency: 'monthly', next_run_date: '2026-03-10', payer_id: OWNER, participants: [OWNER, MGR, MEM] };

test('PUT /recurring/:id weist ab, was POST abweist - und laesst die Serie, wie sie war', async () => {
  const gid = await serienGruppe('Bearbeiten-Pruefung');
  const id = await serieIn(gid);
  const vorher = serienZeile(id);
  const ungueltig = {
    'unbekannter Rhythmus': { frequency: 'daily' },
    'Zahler nicht in der Gruppe': { payer_id: OUTSIDER },
    'Beteiligte nicht in der Gruppe': { participants: [OWNER, OUTSIDER] },
    'Prozente ergeben nicht 100': { split_method: 'percentage', splits: [{ user_id: OWNER, percentage: '50' }, { user_id: MGR, percentage: '20' }, { user_id: MEM, percentage: '20' }] },
    'Genau-Betraege ergeben nicht den Betrag': { split_method: 'exact', splits: [{ user_id: OWNER, amount: '1.00' }, { user_id: MGR, amount: '1.00' }, { user_id: MEM, amount: '1.00' }] },
    'Anteile fehlen': { split_method: 'shares' },
    'Betrag 0': { amount: '0' },
    'Betrag als Zahl': { amount: 9 },
    'kein Titel': { title: '' },
    'kein Datum': { next_run_date: '2026-02-31' },
  };
  for (const [name, extra] of Object.entries(ungueltig)) {
    const body = { ...GUELTIG, ...extra };
    const post = await call('POST', `/groups/${gid}/recurring`, { actor: alsOwner, body });
    const put = await call('PUT', `/recurring/${id}`, { actor: alsOwner, body });
    assert.equal(post.status, 400, `POST: ${name}`);
    assert.equal(put.status, 400, `PUT: ${name}`);
    assert.equal(put.body.error, post.body.error, `dieselbe Ablehnung: ${name}`);
    assert.deepEqual(serienZeile(id), vorher, `unveraendert: ${name}`);
  }
  assert.equal((await serienListe(gid)).length, 1, 'kein abgewiesenes POST hat etwas angelegt');
});

test('PUT /recurring/:id speichert die gepruefte Fassung; gebuchte Ausgaben bleiben, die naechste traegt die neuen Werte', async () => {
  const gid = await serienGruppe('Bearbeiten-Wirkung');
  const id = await serieIn(gid);
  assert.deepEqual(serienLauf(db, '2026-03-10'), { generated: 1, paused: 0, failed: 0 });
  const gebuchteVorher = db.prepare('SELECT id, title, amount_minor, payer_id, updated_at FROM expenses WHERE recurring_rule_id = ?').all(id);
  const ledgerVorher = db.prepare('SELECT * FROM expense_ledger_entries WHERE group_id = ? ORDER BY id').all(gid);

  const r = await call('PUT', `/recurring/${id}`, {
    actor: alsOwner,
    body: {
      title: 'Strom und Gas', amount: '30.00', currency: 'EUR', frequency: 'monthly', next_run_date: '2026-04-10', payer_id: MGR, category: 'utilities',
      split_method: 'shares', participants: [OWNER, MGR],
      // Gehoert nicht in den Snapshot: ein Wert fuer jemanden, der nicht beteiligt ist, und ein fremdes Feld.
      splits: [{ user_id: OWNER, shares: 2, amount: '99.00' }, { user_id: MGR, shares: 1 }, { user_id: MEM, shares: 7 }],
    },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.title, 'Strom und Gas');
  assert.equal(r.body.data.amount, '30.00');
  assert.equal(r.body.data.payer_id, MGR);
  assert.equal(r.body.data.payer_name, 'MGR');
  assert.equal(r.body.data.category, 'utilities');
  assert.deepEqual(r.body.data.participants, [OWNER, MGR]);
  assert.deepEqual(r.body.data.splits, [{ user_id: OWNER, shares: 2 }, { user_id: MGR, shares: 1 }]);
  assert.deepEqual(JSON.parse(serienZeile(id).split_snapshot), { participants: [OWNER, MGR], splits: [{ user_id: OWNER, shares: 2 }, { user_id: MGR, shares: 1 }] });

  assert.deepEqual(db.prepare('SELECT id, title, amount_minor, payer_id, updated_at FROM expenses WHERE recurring_rule_id = ?').all(id), gebuchteVorher, 'gebuchte Ausgabe unberuehrt');
  assert.deepEqual(db.prepare('SELECT * FROM expense_ledger_entries WHERE group_id = ? ORDER BY id').all(gid), ledgerVorher, 'Ledger unberuehrt');

  const verlauf = (await call('GET', `/groups/${gid}/activity`, { actor: alsOwner })).body.data.find((a) => a.type === 'recurring_edited');
  assert.equal(verlauf.entity_id, id);
  assert.equal(verlauf.actor_id, OWNER);
  assert.deepEqual(verlauf.metadata, { title: 'Strom und Gas', amount_minor: 3000, currency: 'EUR', amount: '30.00' });

  assert.deepEqual(serienLauf(db, '2026-04-10'), { generated: 1, paused: 0, failed: 0 });
  const neu = db.prepare('SELECT id, title, amount_minor, payer_id, expense_date FROM expenses WHERE recurring_rule_id = ? ORDER BY id DESC LIMIT 1').get(id);
  assert.deepEqual({ ...neu, id: undefined }, { id: undefined, title: 'Strom und Gas', amount_minor: 3000, payer_id: MGR, expense_date: '2026-04-10' });
  assert.deepEqual(
    db.prepare('SELECT user_id, amount_minor FROM expense_splits WHERE expense_id = ? ORDER BY user_id').all(neu.id),
    [{ user_id: OWNER, amount_minor: 2000 }, { user_id: MGR, amount_minor: 1000 }].sort((a, b) => a.user_id - b.user_id),
  );
});

test('PUT /recurring/:id: was fehlt, bleibt stehen - ein fehlendes Datum faellt nicht auf heute', async () => {
  const gid = await serienGruppe('Bearbeiten-Teilangabe');
  const id = await serieIn(gid, { frequency: 'weekly', payer_id: MGR, participants: [MGR, MEM] });
  const r = await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { title: 'Nur der Titel', amount: '9.00', currency: 'EUR' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const zeile = serienZeile(id);
  assert.equal(zeile.title, 'Nur der Titel');
  assert.equal(zeile.next_run_date, '2026-03-10');
  assert.equal(zeile.frequency, 'weekly');
  assert.equal(zeile.payer_id, MGR);
  assert.deepEqual(JSON.parse(zeile.split_snapshot).participants, [MGR, MEM]);
});

test('PUT /recurring/:id: der Ankertag folgt dem Datum nur, wenn Datum oder Rhythmus wechseln', async () => {
  const gid = await serienGruppe('Bearbeiten-Anker');
  const id = await serieIn(gid, { next_run_date: '2026-01-31' });
  assert.deepEqual(serienLauf(db, '2026-01-31'), { generated: 1, paused: 0, failed: 0 });
  assert.equal(serienZeile(id).next_run_date, '2026-02-28');
  assert.equal(serienZeile(id).anchor_day, 31);

  // Der Dialog schickt den Termin zurueck, den er gezeigt hat: den 28.
  const nurTitel = await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { ...GUELTIG, title: 'Miete', next_run_date: '2026-02-28' } });
  assert.equal(nurTitel.status, 200);
  assert.equal(nurTitel.body.data.anchor_day, 31, 'Anker bleibt der 31.');
  assert.deepEqual(serienLauf(db, '2026-02-28'), { generated: 1, paused: 0, failed: 0 });
  assert.equal(serienZeile(id).next_run_date, '2026-03-31', 'die Serie kehrt auf den 31. zurueck');

  const verlegt = await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { ...GUELTIG, title: 'Miete', next_run_date: '2026-04-15' } });
  assert.equal(verlegt.body.data.next_run_date, '2026-04-15');
  assert.equal(verlegt.body.data.anchor_day, 15, 'ein neues Datum setzt den Anker');

  // Rhythmuswechsel bei gleichem Datum: der Anker ist der Tag dieses Datums.
  db.prepare('UPDATE recurring_expenses SET anchor_day = 31 WHERE id = ?').run(id);
  const jaehrlich = await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { ...GUELTIG, title: 'Miete', next_run_date: '2026-04-15', frequency: 'yearly' } });
  assert.equal(jaehrlich.body.data.frequency, 'yearly');
  assert.equal(jaehrlich.body.data.anchor_day, 15);
});

test('PUT und DELETE /recurring/:id: Verwalter oder wer sie angelegt hat - sonst 403, ausserhalb der Gruppe 404', async () => {
  const gid = await serienGruppe('Serien-Rechte');
  const vomOwner = await serieIn(gid);
  const vomMitglied = (await call('POST', `/groups/${gid}/recurring`, { actor: { id: MEM, role: 'member' }, body: { ...GUELTIG, title: 'Von MEM' } })).body.data.id;
  const body = { ...GUELTIG, title: 'Geaendert' };

  for (const method of ['PUT', 'DELETE']) {
    const fremd = await call(method, `/recurring/${vomOwner}`, { actor: { id: MGR, role: 'member' }, body });
    assert.equal(fremd.status, 403, `${method}: Mitglied ohne Verwalterrecht an fremder Serie`);
    const aussen = await call(method, `/recurring/${vomOwner}`, { actor: { id: OUTSIDER, role: 'member' }, body });
    assert.equal(aussen.status, 404, `${method}: ausserhalb der Gruppe`);
    assert.equal((await call(method, '/recurring/999999', { actor: alsOwner, body })).status, 404, `${method}: unbekannt`);
  }
  assert.equal(serienZeile(vomOwner).title, 'Strom', 'nichts davon hat geschrieben');

  // Wer sie angelegt hat, darf - auch ohne Verwalterrecht.
  assert.equal((await call('PUT', `/recurring/${vomMitglied}`, { actor: { id: MEM, role: 'member' }, body })).status, 200);
  // Der Verwalter darf an jeder Serie der Gruppe, der System-Admin ebenso.
  assert.equal((await call('PUT', `/recurring/${vomMitglied}`, { actor: alsOwner, body: { ...body, title: 'Vom Verwalter' } })).status, 200);
  assert.equal((await call('PUT', `/recurring/${vomMitglied}`, { actor: { id: ADMIN, role: 'admin' }, body: { ...body, title: 'Vom Admin' } })).status, 200);
  assert.equal(serienZeile(vomMitglied).title, 'Vom Admin');

  // Die Liste sagt jedem, was er darf - dieselbe Regel.
  const erlaubt = async (wer) => Object.fromEntries((await serienListe(gid, wer)).map((row) => [row.id, row.can_edit]));
  assert.deepEqual(await erlaubt(alsOwner), { [vomOwner]: true, [vomMitglied]: true });
  assert.deepEqual(await erlaubt({ id: MEM, role: 'member' }), { [vomOwner]: false, [vomMitglied]: true });
  assert.deepEqual(await erlaubt({ id: MGR, role: 'member' }), { [vomOwner]: false, [vomMitglied]: false });

  assert.equal((await call('DELETE', `/recurring/${vomMitglied}`, { actor: { id: MEM, role: 'member' } })).status, 200);
  assert.equal(serienZeile(vomMitglied), undefined);
});

test('DELETE /recurring/:id: gebuchte Ausgaben, Ledger und Salden bleiben; kein Lauf bucht sie mehr', async () => {
  const gid = await serienGruppe('Serie-Loeschen');
  const id = await serieIn(gid);
  const bleibt = await serieIn(gid, { title: 'Bleibt' });
  assert.deepEqual(serienLauf(db, '2026-03-10'), { generated: 2, paused: 0, failed: 0 });
  const ausgaben = () => db.prepare('SELECT * FROM expenses WHERE group_id = ? ORDER BY id').all(gid);
  const ledger = () => db.prepare('SELECT * FROM expense_ledger_entries WHERE group_id = ? ORDER BY id').all(gid);
  const [ausgabenVorher, ledgerVorher, saldenVorher] = [ausgaben(), ledger(), [...(await netByUser(gid))]];
  assert.equal(ausgabenVorher.filter((e) => e.recurring_rule_id === id).length, 1);

  const r = await call('DELETE', `/recurring/${id}`, { actor: alsOwner });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data, { ok: true });
  assert.equal(serienZeile(id), undefined);
  assert.ok(serienZeile(bleibt), 'die Nachbarserie steht');
  assert.deepEqual(ausgaben(), ausgabenVorher, 'gebuchte Ausgaben unberuehrt, samt recurring_rule_id');
  assert.deepEqual(ledger(), ledgerVorher);
  assert.deepEqual([...(await netByUser(gid))], saldenVorher);
  assert.deepEqual((await serienListe(gid)).map((row) => row.id), [bleibt]);

  const verlauf = (await call('GET', `/groups/${gid}/activity`, { actor: alsOwner })).body.data.find((a) => a.type === 'recurring_deleted');
  assert.equal(verlauf.entity_id, id);
  assert.deepEqual(verlauf.metadata, { title: 'Strom', amount_minor: 900, currency: 'EUR', amount: '9.00' });

  // Der naechste Termin der geloeschten Serie entsteht nicht mehr.
  assert.deepEqual(serienLauf(db, '2026-04-10'), { generated: 1, paused: 0, failed: 0 });
  assert.equal(gebucht(id), 1);
  assert.equal((await call('DELETE', `/recurring/${id}`, { actor: alsOwner })).status, 404, 'zweites Loeschen');
});

test('GET /groups/:id/recurring nennt, warum eine Serie nicht bucht - am heutigen Stand, mit der Rechnung des Laufs', async () => {
  const gid = await serienGruppe('Serien-Grund');
  const gesund = await serieIn(gid, { title: 'Gesund', participants: [OWNER, MEM] });
  const austritt = await serieIn(gid, { title: 'Austritt' });
  const kaputt = await serieIn(gid, { title: 'Kaputt' });
  db.prepare("UPDATE recurring_expenses SET split_snapshot = '{participants' WHERE id = ?").run(kaputt);
  assert.equal((await call('DELETE', `/groups/${gid}/members/${MGR}`, { actor: alsOwner })).status, 200);

  const grund = async () => Object.fromEntries((await serienListe(gid)).map((row) => [row.title, row.blocked_reason]));
  assert.deepEqual(await grund(), { Gesund: null, Austritt: 'not_a_member', Kaputt: 'split_invalid' });
  // Die Liste sagt dasselbe wie der Lauf.
  assert.deepEqual(serienLauf(db, '2026-03-10'), { generated: 1, paused: 2, failed: 0 });
  assert.deepEqual(autoPausen(austritt).map((a) => a.reason), ['not_a_member']);
  assert.deepEqual(autoPausen(kaputt).map((a) => a.reason), ['split_invalid']);
  const kaputteZeile = (await serienListe(gid)).find((row) => row.id === kaputt);
  assert.deepEqual([kaputteZeile.participants, kaputteZeile.splits], [[], []], 'ein Snapshot, der kein JSON ist, gibt leere Listen statt eines 500');

  // Bearbeiten repariert beide: der Grund ist weg, die Pause bleibt, bis jemand fortsetzt.
  for (const id of [austritt, kaputt]) {
    const r = await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { ...GUELTIG, title: 'Repariert', participants: [OWNER, MEM] } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.blocked_reason, null);
    assert.ok(r.body.data.paused_at, 'Bearbeiten setzt nicht fort');
  }
  assert.equal((await call('POST', `/recurring/${austritt}/pause`, { actor: alsOwner, body: { missed: 'book' } })).body.data.paused_at, null);
  assert.deepEqual(serienLauf(db, '2026-03-10'), { generated: 1, paused: 0, failed: 0 });
  assert.equal(gebucht(austritt), 1, 'die reparierte Serie bucht wieder');
  void gesund;
});

test('GET /groups/:id/recurring: eine pausierte Serie nennt, was Fortsetzen ueberspringt und wo es landet', async (t) => {
  const gid = await serienGruppe('Serien-Versaeumt');
  const lang = await pausiert(gid, { title: 'Lang', next_run_date: '2026-03-10' });
  const heute = await pausiert(gid, { title: 'Heute', next_run_date: '2026-08-21' });
  const laeuft = await serieIn(gid, { title: 'Laeuft', next_run_date: '2026-03-10' });
  // 23:30 UTC am 20.08. ist in Berlin schon der 21.08.
  await zurZeit(t, '2026-08-20T23:30:00Z', 'Europe/Berlin', async () => {
    const liste = Object.fromEntries((await serienListe(gid)).map((row) => [row.id, [row.missed_count, row.resume_date]]));
    assert.deepEqual(liste[lang], [6, '2026-09-10']);
    assert.deepEqual(liste[heute], [0, '2026-08-21'], 'ein Termin von heute ist nicht versaeumt');
    assert.deepEqual(liste[laeuft], [0, null], 'eine laufende Serie hat nichts fortzusetzen');
    // Die Ankuendigung haelt: Fortsetzen landet genau dort.
    assert.equal((await setzeFort(lang)).body.data.next_run_date, '2026-09-10');
  });
});

// --------------------------------------------------------------------------
// Nacharbeit aus dem Review von #1744.
// --------------------------------------------------------------------------
const lauf = (bis) => serienLauf(db, bis);
const unveraendert = (zeile) => { const { updated_at, ...rest } = zeile; return rest; };

test('PUT /recurring/:id: ein schon gebuchter Termin laesst sich nicht noch einmal ausloesen', async () => {
  const gid = await serienGruppe('Bearbeiten-Doppelbuchung');
  const id = await serieIn(gid);
  // Der Dialog steht offen und zeigt den 10.03.; inzwischen bucht der Lauf.
  assert.deepEqual(lauf('2026-03-10'), { generated: 1, paused: 0, failed: 0 });
  assert.equal(serienZeile(id).next_run_date, '2026-04-10');
  const vorher = serienZeile(id);

  const alt = await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { ...GUELTIG, title: 'Nur der Titel', next_run_date: '2026-03-10' } });
  assert.equal(alt.status, 400, JSON.stringify(alt.body));
  assert.equal(alt.body.reason, 'next_run_not_after_last_booking');
  assert.equal(alt.body.last_booked, '2026-03-10');
  assert.deepEqual(serienZeile(id), vorher, 'nichts geschrieben, auch der Titel nicht');
  assert.deepEqual(lauf('2026-03-31'), { generated: 0, paused: 0, failed: 0 });
  assert.equal(gebucht(id), 1, 'der 10.03. ist genau einmal gebucht');

  // Auch ein frueherer Tag und auch dann, wenn die Buchung inzwischen geloescht ist.
  const ausgabe = db.prepare('SELECT id FROM expenses WHERE recurring_rule_id = ?').get(id).id;
  assert.equal((await call('DELETE', `/expenses/${ausgabe}`, { actor: alsOwner })).status, 200);
  for (const datum of ['2026-03-10', '2026-02-01']) {
    assert.equal((await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { next_run_date: datum } })).body.reason, 'next_run_not_after_last_booking', datum);
  }
  // Der Tag danach ist frei, und derselbe Termin wie jetzt ist keine Verlegung.
  assert.equal((await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { next_run_date: '2026-04-10' } })).status, 200);
  const frei = await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { next_run_date: '2026-03-11' } });
  assert.equal(frei.status, 200, JSON.stringify(frei.body));
  assert.equal(frei.body.data.next_run_date, '2026-03-11');
  // Die Grenze gilt dem Termin, den ein Aufruf SETZT: steht die Serie schon auf
  // einem solchen Tag (die Buchung wurde nachtraeglich umdatiert), bleibt jede
  // andere Bearbeitung moeglich.
  db.prepare("UPDATE expenses SET expense_date = '2026-03-11' WHERE recurring_rule_id = ?").run(id);
  const titel = await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { title: 'Titel geht', next_run_date: '2026-03-11' } });
  assert.equal(titel.status, 200, JSON.stringify(titel.body));
  // Eine Serie ohne Buchung hat keine Grenze.
  const neu = await serieIn(gid, { title: 'Ohne Buchung' });
  assert.equal((await call('PUT', `/recurring/${neu}`, { actor: alsOwner, body: { next_run_date: '2026-01-05' } })).status, 200);
});

test('PUT /recurring/:id ist ein Teil-Update: jedes weggelassene Feld bleibt stehen', async () => {
  const gid = await serienGruppe('Bearbeiten-Felder');
  const anlage = {
    title: 'Internet', description: 'Vertrag bis 2027', amount: '30.00', currency: 'EUR', category: 'utilities', frequency: 'yearly', next_run_date: '2026-05-31',
    payer_id: MGR, split_method: 'shares', participants: [OWNER, MGR], splits: [{ user_id: OWNER, shares: 2 }, { user_id: MGR, shares: 1 }],
  };
  const id = (await call('POST', `/groups/${gid}/recurring`, { actor: alsOwner, body: anlage })).body.data.id;
  const start = unveraendert(serienZeile(id));
  const aenderungen = {
    title: [{ title: 'Glasfaser' }, { title: 'Glasfaser' }],
    amount: [{ amount: '45.00' }, { amount_minor: 4500 }],
    description: [{ description: 'neu' }, { description: 'neu' }],
    'description: null leert': [{ description: null }, { description: null }],
    'description: "" leert': [{ description: '' }, { description: null }],
    category: [{ category: 'rent' }, { category: 'rent' }],
    payer_id: [{ payer_id: OWNER }, { payer_id: OWNER }],
    frequency: [{ frequency: 'monthly' }, { frequency: 'monthly', anchor_day: 31 }],
    next_run_date: [{ next_run_date: '2026-06-15' }, { next_run_date: '2026-06-15', anchor_day: 15 }],
    participants: [{ participants: [OWNER, MGR, MEM], splits: [{ user_id: OWNER, shares: 1 }, { user_id: MGR, shares: 1 }, { user_id: MEM, shares: 1 }] },
      { split_snapshot: JSON.stringify({ participants: [OWNER, MGR, MEM], splits: [{ user_id: OWNER, shares: 1 }, { user_id: MGR, shares: 1 }, { user_id: MEM, shares: 1 }] }) }],
    split_method: [{ split_method: 'equal' }, { split_method: 'equal', split_snapshot: JSON.stringify({ participants: [OWNER, MGR], splits: [] }) }],
    'leerer Koerper': [{}, {}],
  };
  for (const [name, [body, erwartet]] of Object.entries(aenderungen)) {
    db.prepare(`UPDATE recurring_expenses SET title = @title, description = @description, amount_minor = @amount_minor, currency = @currency, payer_id = @payer_id,
      category = @category, split_method = @split_method, split_snapshot = @split_snapshot, frequency = @frequency, next_run_date = @next_run_date, anchor_day = @anchor_day WHERE id = @id`)
      .run({ ...start, group_id: undefined, paused_at: undefined, created_by: undefined, created_at: undefined });
    const r = await call('PUT', `/recurring/${id}`, { actor: alsOwner, body });
    assert.equal(r.status, 200, `${name}: ${JSON.stringify(r.body)}`);
    assert.deepEqual(unveraendert(serienZeile(id)), { ...start, ...erwartet }, name);
  }
});

test('PUT /recurring/:id ohne `currency`: Waehrung und Betrag der Serie bleiben', async () => {
  const gid = await serienGruppe('Bearbeiten-Waehrung');
  const id = await serieIn(gid, { amount: '900', currency: 'JPY' });
  const r = await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { title: 'Yen' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([serienZeile(id).currency, serienZeile(id).amount_minor], ['JPY', 900]);
  // Der neue Betrag wird im Raster der Serie gelesen, nicht in dem der Gruppe (EUR).
  assert.equal((await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { amount: '12.50' } })).status, 400, 'JPY kennt keine Nachkommastellen');
  assert.equal((await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { amount: '1200' } })).body.data.amount_minor, 1200);
});

test('Altform des Snapshots (Liste fertiger Anteile): die Beteiligten bleiben, GET nennt sie, PUT schreibt die lesbare Form', async () => {
  const gid = await serienGruppe('Bearbeiten-Altform');
  const id = await serieIn(gid, { participants: [OWNER, MEM] });
  db.prepare('UPDATE recurring_expenses SET split_snapshot = ? WHERE id = ?')
    .run(JSON.stringify([{ user_id: OWNER, amount_minor: 450 }, { user_id: MEM, amount_minor: 450 }]), id);
  const gezeigt = (await serienListe(gid)).find((row) => row.id === id);
  assert.equal(gezeigt.blocked_reason, 'split_invalid', 'der Lauf liest diese Form nicht');
  assert.deepEqual(gezeigt.participants, [OWNER, MEM]);
  const r = await call('PUT', `/recurring/${id}`, { actor: alsOwner, body: { title: 'Repariert' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(JSON.parse(serienZeile(id).split_snapshot), { participants: [OWNER, MEM], splits: [] }, 'nicht der Zahler allein');
  assert.equal(r.body.data.blocked_reason, null);
});

test('GET /groups/:id/recurring: ausserhalb der Gruppe 404 - Aussenstehender und Gast einer anderen Gruppe', async () => {
  const gid = await serienGruppe('Serien-Lesen');
  await serieIn(gid, { title: 'Geheim' });
  for (const [name, wer] of [['Aussenstehender', { id: OUTSIDER, role: 'member' }], ['Gast einer anderen Gruppe', { id: GUEST_ID, role: 'member' }]]) {
    const r = await call('GET', `/groups/${gid}/recurring`, { actor: wer });
    assert.equal(r.status, 404, name);
    assert.equal(JSON.stringify(r.body).includes('Geheim'), false, name);
  }
  assert.equal((await call('GET', `/groups/${gid}/recurring`, { actor: { id: MEM, role: 'member' } })).status, 200, 'ein Mitglied liest');
});

test('unbookableReason: ein Fehler, der kein "unbuchbar" ist, wird weitergeworfen statt zum Grund erklaert', async () => {
  const { unbookableReason } = await import('../server/services/split-expenses-scheduler.js');
  const zeile = { group_id: 1, payer_id: 1, amount_minor: 900, currency: 'EUR', split_method: 'equal', split_snapshot: JSON.stringify({ participants: [1], splits: [] }) };
  const kaputt = { prepare() { throw new TypeError('nicht die Serie'); } };
  assert.throws(() => unbookableReason(kaputt, zeile), TypeError);
});

// --------------------------------------------------------------------------
// Archivierte Gruppe (#1747): der Server sperrt jede Aenderung, nicht nur die
// Seite. Wiederherstellen bleibt moeglich; Lesen ebenfalls.
// --------------------------------------------------------------------------
const OWNER_ACTOR = { id: OWNER, role: 'member' };
const MGR_ACTOR = { id: MGR, role: 'member' };
const MEM_ACTOR = { id: MEM, role: 'member' };
const TOKEN_ACTOR = { id: OWNER, role: 'member', scopes: ['budget:write'] };

// Alles, was eine Schreibroute der Gruppe anfassen koennte.
function gruppenStand(gid) {
  const q = (sql) => db.prepare(sql).all(gid);
  return JSON.stringify({
    gruppe: q('SELECT * FROM expense_groups WHERE id = ?'),
    mitglieder: q('SELECT * FROM expense_group_members WHERE group_id = ? ORDER BY user_id'),
    ausgaben: q('SELECT * FROM expenses WHERE group_id = ? ORDER BY id'),
    anteile: q('SELECT s.* FROM expense_splits s JOIN expenses e ON e.id = s.expense_id WHERE e.group_id = ? ORDER BY s.id'),
    kommentare: q('SELECT c.* FROM expense_comments c JOIN expenses e ON e.id = c.expense_id WHERE e.group_id = ? ORDER BY c.id'),
    ledger: q('SELECT * FROM expense_ledger_entries WHERE group_id = ? ORDER BY id'),
    zahlungen: q('SELECT * FROM settlements WHERE group_id = ? ORDER BY id'),
    serien: q('SELECT * FROM recurring_expenses WHERE group_id = ? ORDER BY id'),
    verlauf: q('SELECT id FROM expense_activity WHERE group_id = ? ORDER BY id'),
    gaeste: db.prepare('SELECT COUNT(*) AS n FROM split_expense_guest_users WHERE group_id = ?').get(gid).n,
    nutzer: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
  });
}

// Eine Gruppe mit Owner, Manager (admin) und Mitglied; je ein Datensatz von
// Owner UND Mitglied, damit auch das Mitglied an "seinem" Datensatz ankommt.
async function archivGruppe(name) {
  const gid = await serienGruppe(name);
  assert.equal((await call('POST', `/groups/${gid}/members`, { actor: OWNER_ACTOR, body: { user_id: MGR, role: 'admin' } })).status, 201);
  const ids = {};
  for (const [wer, actor] of [['owner', OWNER_ACTOR], ['mem', MEM_ACTOR]]) {
    const e = await call('POST', `/groups/${gid}/expenses`, { actor, body: { title: `Ausgabe ${wer}`, amount: '12.00', currency: 'EUR', payer_id: actor.id, participants: [OWNER, MEM], expense_date: '2026-03-05' } });
    assert.equal(e.status, 201, JSON.stringify(e.body));
    const z = await call('POST', `/groups/${gid}/settlements`, { actor, body: { payer_id: MEM, payee_id: OWNER, amount: '1.00', currency: 'EUR' } });
    assert.equal(z.status, 201, JSON.stringify(z.body));
    ids[wer] = { expense: e.body.data.id, settlement: z.body.data.id, series: await serieIn(gid, { title: `Serie ${wer}` }) };
    db.prepare('UPDATE recurring_expenses SET created_by = ? WHERE id = ?').run(actor.id, ids[wer].series);
  }
  return { gid, ids };
}

// Jede Schreibroute einer Gruppe. `mem` ist, was ein einfaches Mitglied
// (Rolle guest) bekommt: 409, wo es schreiben duerfte (die Gruppe oder sein
// eigener Datensatz), 403 bei Gruppenverwaltung und fremden Datensaetzen.
function schreibRouten(gid, ids) {
  const expenseBody = { title: 'Neu', amount: '5.00', currency: 'EUR', payer_id: OWNER, participants: [OWNER, MEM], expense_date: '2026-03-06' };
  const own = (actor) => (actor.id === MEM ? ids.mem : ids.owner);
  return (actor) => [
    ['PATCH group', 'PATCH', `/groups/${gid}`, { name: 'Umbenannt' }, 'manage'],
    ['POST members', 'POST', `/groups/${gid}/members`, { user_id: OUTSIDER, role: 'guest' }, 'manage'],
    ['DELETE member', 'DELETE', `/groups/${gid}/members/${MEM}`, undefined, 'manage'],
    ['POST guests', 'POST', `/groups/${gid}/guests`, { display_name: 'Archivgast', password: 'ein-langes-passwort' }, 'manage'],
    ['POST expenses', 'POST', `/groups/${gid}/expenses`, expenseBody, 'any'],
    ['PUT expense', 'PUT', `/expenses/${own(actor).expense}`, whole(expenseBody), 'own'],
    ['DELETE expense', 'DELETE', `/expenses/${own(actor).expense}`, undefined, 'own'],
    ['POST comment', 'POST', `/expenses/${own(actor).expense}/comments`, { comment: 'Hallo' }, 'any'],
    ['POST settlements', 'POST', `/groups/${gid}/settlements`, { payer_id: MEM, payee_id: OWNER, amount: '1.00', currency: 'EUR' }, 'any'],
    ['POST settlement reverse', 'POST', `/groups/${gid}/settlements/${own(actor).settlement}/reverse`, undefined, 'own'],
    ['POST recurring', 'POST', `/groups/${gid}/recurring`, { title: 'Neu', amount: '9.00', currency: 'EUR', frequency: 'monthly', next_run_date: '2026-04-10', payer_id: OWNER, participants: [OWNER, MEM] }, 'any'],
    ['PUT recurring', 'PUT', `/recurring/${own(actor).series}`, { title: 'Anders' }, 'own'],
    ['DELETE recurring', 'DELETE', `/recurring/${own(actor).series}`, undefined, 'own'],
    ['POST recurring pause', 'POST', `/recurring/${own(actor).series}/pause`, {}, 'own'],
  ];
}

test('archivierte Gruppe: jede Schreibroute antwortet 409 group_archived und aendert nichts (Manager, Mitglied, Token)', async () => {
  const { gid, ids } = await archivGruppe('Archiv-Sperre');
  assert.equal((await call('POST', `/groups/${gid}/archive`, { actor: OWNER_ACTOR })).status, 200);
  const vorher = gruppenStand(gid);
  const routen = schreibRouten(gid, ids);
  for (const [wer, actor] of [['Owner', OWNER_ACTOR], ['Manager', MGR_ACTOR], ['Mitglied', MEM_ACTOR], ['Token', TOKEN_ACTOR]]) {
    for (const [name, method, path, body, regel] of routen(actor)) {
      const r = await call(method, path, { actor, body });
      // Ein eingeschraenktes Token legt kein Gastkonto an, in keiner Gruppe.
      const verwehrt = (actor.id === MEM && regel === 'manage') || (actor === TOKEN_ACTOR && name === 'POST guests');
      const erwartet = verwehrt ? 403 : 409;
      assert.equal(r.status, erwartet, `${wer}: ${name} -> ${JSON.stringify(r.body)}`);
      if (erwartet === 409) {
        assert.equal(r.body.reason, 'group_archived', `${wer}: ${name}`);
        assert.equal(r.body.error, 'This group is archived. Restore it to make changes.', `${wer}: ${name}`);
      }
      assert.equal(gruppenStand(gid), vorher, `${wer}: ${name} hat nichts geaendert`);
    }
  }
});

test('archivierte Gruppe: 404 und 403 gehen vor 409 - nichts ueber den Zustand verraten', async () => {
  const { gid, ids } = await archivGruppe('Archiv-Reihenfolge');
  await call('POST', `/groups/${gid}/archive`, { actor: OWNER_ACTOR });
  const vorher = gruppenStand(gid);
  const outsider = { id: OUTSIDER, role: 'member' };
  for (const [name, method, path, body] of schreibRouten(gid, ids)(OWNER_ACTOR)) {
    const r = await call(method, path, { actor: outsider, body });
    assert.equal(r.status, 404, `Aussenstehender: ${name}`);
    assert.notEqual(r.body.reason, 'group_archived', `Aussenstehender: ${name}`);
  }
  // Das Mitglied an fremden Datensaetzen: 403, nicht 409.
  for (const [name, method, path, body] of [
    ['PUT expense', 'PUT', `/expenses/${ids.owner.expense}`, whole({ title: 'X', amount: '1.00', currency: 'EUR', payer_id: OWNER, participants: [OWNER, MEM] })],
    ['DELETE expense', 'DELETE', `/expenses/${ids.owner.expense}`],
    ['reverse', 'POST', `/groups/${gid}/settlements/${ids.owner.settlement}/reverse`],
    ['PUT recurring', 'PUT', `/recurring/${ids.owner.series}`, { title: 'X' }],
    ['DELETE recurring', 'DELETE', `/recurring/${ids.owner.series}`],
    ['pause', 'POST', `/recurring/${ids.owner.series}/pause`, {}],
  ]) {
    const r = await call(method, path, { actor: MEM_ACTOR, body });
    assert.equal(r.status, 403, `Mitglied, fremder Datensatz: ${name}`);
  }
  assert.equal(gruppenStand(gid), vorher);
});

test('archivierte Gruppe: Lesen bleibt, Wiederherstellen und erneutes Archivieren gehen, danach wird wieder geschrieben', async () => {
  const { gid, ids } = await archivGruppe('Archiv-Lesen');
  await call('POST', `/groups/${gid}/archive`, { actor: OWNER_ACTOR });
  for (const path of [`/groups/${gid}/members`, `/groups/${gid}/expenses`, `/groups/${gid}/balances`, `/groups/${gid}/recurring`, `/groups/${gid}/activity`, '/groups?status=archived']) {
    assert.equal((await call('GET', path, { actor: MEM_ACTOR })).status, 200, path);
  }
  assert.equal((await call('POST', `/groups/${gid}/archive`, { actor: OWNER_ACTOR })).status, 200, 'zweimal archivieren schadet nicht');
  assert.equal((await call('DELETE', `/groups/${gid}`, { actor: OWNER_ACTOR })).status, 409, 'Loeschen bleibt an die Finanzhistorie gebunden');

  assert.equal((await call('POST', `/groups/${gid}/unarchive`, { actor: OWNER_ACTOR })).status, 200);
  const expense = { title: 'Wieder da', amount: '5.00', currency: 'EUR', payer_id: OWNER, participants: [OWNER, MEM], expense_date: '2026-03-06' };
  assert.equal((await call('POST', `/groups/${gid}/expenses`, { actor: MEM_ACTOR, body: expense })).status, 201);
  assert.equal((await call('PUT', `/expenses/${ids.mem.expense}`, { actor: MEM_ACTOR, body: whole(expense) })).status, 200);
  assert.equal((await call('POST', `/expenses/${ids.mem.expense}/comments`, { actor: MEM_ACTOR, body: { comment: 'Hallo' } })).status, 201);
  assert.equal((await call('POST', `/groups/${gid}/settlements`, { actor: MEM_ACTOR, body: { payer_id: MEM, payee_id: OWNER, amount: '1.00', currency: 'EUR' } })).status, 201);
  assert.equal((await call('PATCH', `/groups/${gid}`, { actor: OWNER_ACTOR, body: { name: 'Wieder aktiv' } })).status, 200);
  assert.equal((await call('POST', `/recurring/${ids.mem.series}/pause`, { actor: MEM_ACTOR, body: {} })).status, 200);
});

test('Buchungslauf: eine archivierte Gruppe wird weder gebucht noch pausiert; Wiederherstellen rueckt hinter die Luecke', async (t) => {
  const archiviert = await serienGruppe('Lauf-Archiv');
  const aktiv = await serienGruppe('Lauf-Aktiv');
  const serie = await serieIn(archiviert, { title: 'Faellig im Archiv', next_run_date: '2026-03-10' });
  const kaputt = await serieIn(archiviert, { title: 'Kaputt im Archiv', next_run_date: '2026-03-10' });
  db.prepare("UPDATE recurring_expenses SET split_snapshot = '{participants' WHERE id = ?").run(kaputt);
  const pausiert = await serieIn(archiviert, { title: 'Pausiert im Archiv', next_run_date: '2026-03-10' });
  db.prepare("UPDATE recurring_expenses SET paused_at = '2026-02-01T00:00:00Z' WHERE id = ?").run(pausiert);
  const daneben = await serieIn(aktiv, { title: 'Aktive Gruppe', next_run_date: '2026-03-10' });
  assert.equal((await call('POST', `/groups/${archiviert}/archive`, { actor: OWNER_ACTOR })).status, 200);

  // Die Luecke: der Lauf sieht fuer die archivierte Gruppe nichts, auch nicht
  // die unbuchbare Serie, die er sonst pausierte; die aktive Gruppe laeuft.
  assert.deepEqual(serienLauf(db, '2026-06-15'), { generated: 1, paused: 0, failed: 0 });
  assert.equal(gebucht(daneben), 1);
  db.prepare('UPDATE recurring_expenses SET paused_at = ? WHERE id = ?').run('2026-06-15T00:00:00Z', daneben);
  for (const id of [serie, kaputt]) {
    assert.equal(gebucht(id), 0);
    assert.deepEqual(serienStand(id), { next_run_date: '2026-03-10', paused_at: null });
  }
  assert.deepEqual(autoPausen(kaputt), []);
  assert.deepEqual(serienLauf(db, '2026-06-15'), { generated: 0, paused: 0, failed: 0 });

  // Wiederherstellen am 15.06.: jede unpausierte Serie steht auf dem ersten
  // Termin ab heute, die pausierte bleibt, wie sie ist.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') });
  const ok = await call('POST', `/groups/${archiviert}/unarchive`, { actor: OWNER_ACTOR });
  t.mock.timers.reset();
  assert.equal(ok.status, 200);
  for (const id of [serie, kaputt]) assert.equal(serienStand(id).next_run_date, '2026-07-10');
  assert.deepEqual(serienStand(pausiert), { next_run_date: '2026-03-10', paused_at: '2026-02-01T00:00:00Z' });
  const eintrag = db.prepare("SELECT metadata FROM expense_activity WHERE group_id = ? AND type = 'group_unarchived'").get(archiviert);
  assert.deepEqual(JSON.parse(eintrag.metadata), { skipped: 8 }, 'je Serie vier uebersprungene Termine (Maerz bis Juni)');

  // Die Luecke wird nie gebucht: am Tag davor nichts, am 10.07. genau ein Termin.
  assert.deepEqual(serienLauf(db, '2026-07-09'), { generated: 0, paused: 0, failed: 0 });
  assert.equal(gebucht(serie), 0);
  assert.deepEqual(serienLauf(db, '2026-07-10'), { generated: 1, paused: 1, failed: 0 }, 'ein Termin der gesunden Serie, die kaputte pausiert erst jetzt');
  assert.equal(gebucht(serie), 1);
  assert.equal(db.prepare('SELECT expense_date FROM expenses WHERE recurring_rule_id = ?').get(serie).expense_date, '2026-07-10');
  assert.equal(serienStand(serie).next_run_date, '2026-08-10');
  assert.equal(serienLauf(db, '2026-07-10').generated, 0, 'kein zweiter Termin aus der Luecke');
});

test('POST /unarchive auf einer aktiven Gruppe: 200, Serien bleiben, wie sie sind', async (t) => {
  const aktiv = await serienGruppe('Unarchive-Aktiv');
  const serie = await serieIn(aktiv, { title: 'Rueckstand bleibt', next_run_date: '2026-03-10' });
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-15T12:00:00Z') });
  const r = await call('POST', `/groups/${aktiv}/unarchive`, { actor: OWNER_ACTOR });
  t.mock.timers.reset();
  assert.equal(r.status, 200);
  assert.deepEqual(serienStand(serie), { next_run_date: '2026-03-10', paused_at: null });
  const eintrag = db.prepare("SELECT metadata FROM expense_activity WHERE group_id = ? AND type = 'group_unarchived'").get(aktiv);
  assert.deepEqual(JSON.parse(eintrag.metadata || '{}'), {}, 'kein skipped bei einer Gruppe, die nicht archiviert war');
});

// Seit #2810 steht die Pruefung des Schemas vor allem: ein Rumpf ausserhalb
// des Schemas ist 400. Ein Rumpf in seiner Form, den erst der Handler ablehnt
// (members ohne ID, ein Gast mit zu kurzem Passwort), trifft die 409 weiter zuerst.
test('archivierte Gruppe: Mitglied und Gast antworten 409 noch vor der Body-Pruefung des Handlers (kein 400)', async () => {
  const { gid } = await archivGruppe('Archiv-Body');
  await call('POST', `/groups/${gid}/archive`, { actor: OWNER_ACTOR });
  const vorher = gruppenStand(gid);
  for (const [name, path, body] of /** @type {Array<[string, string, Record<string, unknown>]>} */ ([
    ['members', `/groups/${gid}/members`, {}],
    ['guests', `/groups/${gid}/guests`, { display_name: 'Gast', password: 'kurz' }],
  ])) {
    const r = await call('POST', path, { actor: OWNER_ACTOR, body });
    assert.equal(r.status, 409, `${name}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.reason, 'group_archived', name);
  }
  assert.equal(gruppenStand(gid), vorher);
});

// --------------------------------------------------------------------------
// Summen einer Gruppe (#1888 je Person, #1941 je Kategorie) und die Kategorie
// beim Bearbeiten. Zwei Waehrungen, eine Fremdwaehrungs-Ausgabe (gezaehlt in
// `converted_currency`, der Waehrung der Salden), eine geloeschte Ausgabe,
// ein Ausgleich und mehr Ausgaben als eine Seite der Liste (30).
// --------------------------------------------------------------------------
const OWNER_A = { id: OWNER, role: 'member' };
let SUM_GROUP;
async function summen(viewer = OWNER_A) {
  const r = await call('GET', `/groups/${SUM_GROUP}/balances`, { actor: viewer });
  assert.equal(r.status, 200);
  return r.body.data;
}

test('setup Summen: Gruppe mit zwei Waehrungen, geloeschter Ausgabe, Ausgleich und 31 Kleinbetraegen', async () => {
  const g = await call('POST', '/groups', { actor: OWNER_A, body: { name: 'Reise-Kasse', type: 'travel', default_currency: 'EUR' } });
  SUM_GROUP = g.body.data.id;
  await call('POST', `/groups/${SUM_GROUP}/members`, { actor: OWNER_A, body: { user_id: MGR, role: 'admin' } });
  await call('POST', `/groups/${SUM_GROUP}/members`, { actor: OWNER_A, body: { user_id: MEM, role: 'guest' } });
  const ausgabe = async (body) => {
    const r = await call('POST', `/groups/${SUM_GROUP}/expenses`, { actor: OWNER_A, body: { split_method: 'equal', expense_date: '2026-07-01', ...body } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.data.id;
  };
  await ausgabe({ title: 'Faehre', amount: '30.00', currency: 'EUR', category: 'travel', payer_id: OWNER, participants: [OWNER, MGR, MEM] });
  await ausgabe({ title: 'Hotel', amount: '110.00', currency: 'USD', converted_amount: '100.00', converted_currency: 'EUR', category: 'travel', payer_id: MGR, participants: [OWNER, MGR] });
  await ausgabe({ title: 'Migros', amount: '60.00', currency: 'CHF', category: 'groceries', payer_id: MGR, participants: [OWNER, MGR] });
  await ausgabe({ title: 'Bergbahn', amount: '20.00', currency: 'CHF', category: 'travel', payer_id: OWNER, participants: [OWNER, MGR] });
  const weg = await ausgabe({ title: 'Doppelt erfasst', amount: '50.00', currency: 'EUR', category: 'groceries', payer_id: MEM, participants: [OWNER, MGR, MEM] });
  assert.equal((await call('DELETE', `/expenses/${weg}`, { actor: OWNER_A })).status, 200);
  for (let i = 0; i < 31; i += 1) {
    await ausgabe({ title: `Kaffee ${i}`, amount: '1.00', currency: 'EUR', category: 'groceries', payer_id: MEM, participants: [MEM] });
  }
  const s = await call('POST', `/groups/${SUM_GROUP}/settlements`, { actor: OWNER_A, body: { payer_id: MGR, payee_id: OWNER, amount: '5.00', currency: 'EUR' } });
  assert.equal(s.status, 201, JSON.stringify(s.body));
});

test('#1888: je Person und Waehrung, was sie bezahlt hat und ihr eigener Anteil - vollstaendig ueber mehr als eine Seite', async () => {
  const { member_totals: rows } = await summen();
  assert.ok(Array.isArray(rows), 'member_totals fehlt in der Antwort');
  const kurz = rows.map((r) => [r.currency, r.user_id, r.paid_minor, r.share_minor]);
  assert.deepEqual(kurz, [
    ['CHF', MGR, 6000, 4000],
    ['CHF', OWNER, 2000, 4000],
    ['EUR', MEM, 3100, 4100],
    ['EUR', MGR, 10000, 6000],
    ['EUR', OWNER, 3000, 6000],
  ], 'Fremdwaehrung in converted_currency, geloeschte Ausgabe und Ausgleich zaehlen nicht, keine Zeile ohne Betrag');
  const mgrEur = rows.find((r) => r.currency === 'EUR' && r.user_id === MGR);
  assert.equal(mgrEur.paid, '100.00');
  assert.equal(mgrEur.share, '60.00');
  assert.equal(mgrEur.display_name, 'MGR');
});

test('#1888: bezahlt minus Anteil ist der Saldo vor allen Ausgleichen', async () => {
  const { member_totals: rows } = await summen();
  const vorAusgleich = new Map(db.prepare(`
    SELECT currency || ':' || user_id AS k, SUM(amount_minor) AS net
    FROM expense_ledger_entries
    WHERE group_id = ? AND source_type IN ('expense', 'expense_reversal')
    GROUP BY currency, user_id
  `).all(SUM_GROUP).map((r) => [r.k, r.net]));
  for (const r of rows) {
    assert.equal(r.paid_minor - r.share_minor, vorAusgleich.get(`${r.currency}:${r.user_id}`) ?? 0, `${r.currency} ${r.user_id}`);
  }
});

test('#1941: je Kategorie und Waehrung die Summe der aktiven Ausgaben, die groesste zuerst', async () => {
  const { category_totals: rows } = await summen();
  assert.ok(Array.isArray(rows), 'category_totals fehlt in der Antwort');
  assert.deepEqual(rows.map((r) => [r.currency, r.category, r.total_minor, r.total]), [
    ['CHF', 'groceries', 6000, '60.00'],
    ['CHF', 'travel', 2000, '20.00'],
    ['EUR', 'travel', 13000, '130.00'],
    ['EUR', 'groceries', 3100, '31.00'],
  ]);
});

test('#1941: wer das Modul nur lesen darf, bekommt dieselben Summen', async () => {
  const lesend = await summen({ id: MEM, role: 'member', moduleAccess: { budget: 'read' } });
  const voll = await summen();
  assert.deepEqual(lesend.member_totals, voll.member_totals);
  assert.deepEqual(lesend.category_totals, voll.category_totals);
});

test('#1941: eine Gruppe ohne Ausgaben hat keine Summen', async () => {
  const g = await call('POST', '/groups', { actor: OWNER_A, body: { name: 'Leer-Kasse', type: 'travel', default_currency: 'EUR' } });
  const r = await call('GET', `/groups/${g.body.data.id}/balances`, { actor: OWNER_A });
  assert.deepEqual(r.body.data.member_totals, []);
  assert.deepEqual(r.body.data.category_totals, []);
});

test('#1941: der Kategoriefilter liefert ueber alle Seiten genau die Ausgaben der Kategorie', async () => {
  const r = await call('GET', `/groups/${SUM_GROUP}/expenses?category=groceries&limit=100`, { actor: OWNER_A });
  assert.equal(r.body.data.length, 32, 'Migros + 31 Kaffee, ohne die geloeschte');
  assert.ok(r.body.data.every((e) => e.category === 'groceries'));
});

test('#1941: PUT ohne `category` laesst die Kategorie stehen, eine unbekannte faellt wie bisher auf general', async () => {
  const created = await call('POST', `/groups/${SUM_GROUP}/expenses`, {
    actor: OWNER_A,
    body: { title: 'Zug', amount: '12.00', currency: 'EUR', category: 'travel', split_method: 'equal', payer_id: OWNER, participants: [OWNER, MGR], expense_date: '2026-07-02' },
  });
  assert.equal(created.body.data.category, 'travel');
  const id = created.body.data.id;
  const nurBetrag = await call('PUT', `/expenses/${id}`, { actor: OWNER_A, body: whole({ title: 'Zug', amount: '14.00', currency: 'EUR', split_method: 'equal' }) });
  assert.equal(nurBetrag.status, 200, JSON.stringify(nurBetrag.body));
  assert.equal(nurBetrag.body.data.amount_minor, 1400);
  assert.equal(nurBetrag.body.data.category, 'travel', 'ein PUT ohne Kategorie setzte sie auf general zurueck');
  const mitNull = await call('PUT', `/expenses/${id}`, { actor: OWNER_A, body: whole({ title: 'Zug', amount: '14.00', currency: 'EUR', category: null }) });
  assert.equal(mitNull.body.data.category, 'travel', 'null heisst: nicht genannt');
  const gewechselt = await call('PUT', `/expenses/${id}`, { actor: OWNER_A, body: whole({ title: 'Zug', amount: '14.00', currency: 'EUR', category: 'shopping' }) });
  assert.equal(gewechselt.body.data.category, 'shopping');
  // Seit #2810 ist eine unbekannte Kategorie 400 statt still `general`, und nichts aendert sich.
  const unbekannt = await call('PUT', `/expenses/${id}`, { actor: OWNER_A, body: whole({ title: 'Zug', amount: '14.00', currency: 'EUR', category: 'casino' }) });
  assert.equal(unbekannt.status, 400);
  assert.deepEqual(unbekannt.body.fields, [{ path: 'body/category', rule: 'enum' }]);
  assert.equal(db.prepare('SELECT category FROM expenses WHERE id = ?').get(id).category, 'shopping');
  assert.equal((await call('DELETE', `/expenses/${id}`, { actor: OWNER_A })).status, 200);
});

// --------------------------------------------------------------------------
// Budget-Kategorien in der Aufteilung (R24, E12): Migration 271 + Routen
// --------------------------------------------------------------------------
test('Migration 271: eine frische Datenbank traegt budget_category an Ausgaben und Serien, NULL als Standard', () => {
  for (const table of ['expenses', 'recurring_expenses']) {
    const col = db.prepare(`PRAGMA table_info(${table})`).all().find((c) => c.name === 'budget_category');
    assert.ok(col, `${table}.budget_category vorhanden`);
    assert.equal(col.notnull, 0);
    assert.equal(col.dflt_value, null);
  }
});

test('Migration 271: eine Bestandsdatenbank mit altem Schema behaelt ihre Ausgaben, die Kategorie wird uebertragen', async () => {
  const { default: Database } = await import('better-sqlite3-multiple-ciphers');
  const old = new Database(':memory:');
  // Das Schema vor 271: Ausgaben und Serien mit der eigenen Kategorie-Liste,
  // dazu die Budget-Kategorien aus Migration 16 (eine davon hat der Haushalt
  // geloescht: 'education').
  old.exec(`
    CREATE TABLE budget_categories (key TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0);
    INSERT INTO budget_categories (key, name, type) VALUES
      ('housing', 'Housing / Home', 'expense'), ('food', 'Food', 'expense'), ('leisure', 'Leisure', 'expense'),
      ('shopping_clothing', 'Shopping', 'expense'), ('personal_health', 'Health', 'expense');
    CREATE TABLE expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, title TEXT NOT NULL, amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL, payer_id INTEGER NOT NULL, category TEXT NOT NULL DEFAULT 'general'
    );
    CREATE TABLE recurring_expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT, group_id INTEGER NOT NULL, title TEXT NOT NULL, amount_minor INTEGER NOT NULL,
      currency TEXT NOT NULL, payer_id INTEGER NOT NULL, category TEXT NOT NULL DEFAULT 'general'
    );
    INSERT INTO expenses (group_id, title, amount_minor, currency, payer_id, category) VALUES
      (1, 'REWE', 3000, 'EUR', 1, 'groceries'), (1, 'Miete', 90000, 'EUR', 1, 'rent'), (1, 'Futter', 2000, 'EUR', 1, 'pets'),
      (1, 'Hefte', 500, 'EUR', 1, 'school'), (1, 'Sonstwas', 100, 'EUR', 1, 'general');
    INSERT INTO recurring_expenses (group_id, title, amount_minor, currency, payer_id, category) VALUES (1, 'Strom', 7800, 'EUR', 1, 'utilities');
  `);
  const migration = dbmod.MIGRATIONS.find((m) => m.version === 271);
  assert.ok(migration, 'Migration 271 vorhanden');
  migration.up(old);
  assert.deepEqual(
    old.prepare('SELECT title, amount_minor, category, budget_category FROM expenses ORDER BY id').all().map((r) => ({ ...r })),
    [
      { title: 'REWE', amount_minor: 3000, category: 'groceries', budget_category: 'food' },
      { title: 'Miete', amount_minor: 90000, category: 'rent', budget_category: 'housing' },
      { title: 'Futter', amount_minor: 2000, category: 'pets', budget_category: null },
      { title: 'Hefte', amount_minor: 500, category: 'school', budget_category: null },
      { title: 'Sonstwas', amount_minor: 100, category: 'general', budget_category: null },
    ],
    'alte Kategorie bleibt, die Budget-Kategorie nur, wo der Schluessel existiert',
  );
  assert.equal(old.prepare('SELECT budget_category FROM recurring_expenses').get().budget_category, 'housing');
  // Ein zweiter Lauf (gedriftete Datenbank) scheitert nicht und ueberschreibt keine spaetere Wahl.
  old.prepare("UPDATE expenses SET budget_category = 'leisure' WHERE title = 'REWE'").run();
  migration.up(old);
  assert.equal(old.prepare("SELECT budget_category FROM expenses WHERE title = 'REWE'").get().budget_category, 'leisure');
  old.close();
});

test('POST/PUT /expenses: budget_category wird gespeichert, ein PUT ohne sie laesst sie stehen, null leert sie, unbekannt -> 400', async () => {
  const g = await call('POST', '/groups', { actor: OWNER_A, body: { name: 'Budget-Kategorien', type: 'general', default_currency: 'EUR' } });
  const gid = g.body.data.id;
  const base = { title: 'Bäcker', amount: '6.00', currency: 'EUR', split_method: 'equal', payer_id: OWNER, participants: [OWNER] };
  const created = await call('POST', `/groups/${gid}/expenses`, { actor: OWNER_A, body: { ...base, budget_category: 'food' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.budget_category, 'food');
  const id = created.body.data.id;
  const kept = await call('PUT', `/expenses/${id}`, { actor: OWNER_A, body: whole({ ...base, amount: '7.00' }) });
  assert.equal(kept.status, 200);
  assert.equal(kept.body.data.budget_category, 'food', 'nicht genannt heisst: bleibt');
  const moved = await call('PUT', `/expenses/${id}`, { actor: OWNER_A, body: whole({ ...base, budget_category: 'leisure' }) });
  assert.equal(moved.body.data.budget_category, 'leisure');
  const cleared = await call('PUT', `/expenses/${id}`, { actor: OWNER_A, body: whole({ ...base, budget_category: null }) });
  assert.equal(cleared.body.data.budget_category, null);
  const income = await call('PUT', `/expenses/${id}`, { actor: OWNER_A, body: whole({ ...base, budget_category: 'Erwerbseinkommen' }) });
  assert.equal(income.status, 400, 'eine Einnahme-Kategorie ist keine Ausgabe-Kategorie');
  const unknown = await call('POST', `/groups/${gid}/expenses`, { actor: OWNER_A, body: { ...base, title: 'Falsch', budget_category: 'casino' } });
  assert.equal(unknown.status, 400);
  assert.match(unknown.body.error, /budget category/i);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM expenses WHERE group_id = ? AND title = 'Falsch'").get(gid).n, 0);
  assert.equal(db.prepare('SELECT budget_category FROM expenses WHERE id = ?').get(id).budget_category, null, 'die abgelehnten Aufrufe schrieben nichts');
});

test('GET /expenses?budget_category und /balances: Filter nach Budget-Kategorie, "none" fuer ohne, Summen je Budget-Kategorie', async () => {
  const g = await call('POST', '/groups', { actor: OWNER_A, body: { name: 'Budget-Filter', type: 'general', default_currency: 'EUR' } });
  const gid = g.body.data.id;
  const add = (title, amount, budget_category) => call('POST', `/groups/${gid}/expenses`, {
    actor: OWNER_A, body: { title, amount, currency: 'EUR', split_method: 'equal', payer_id: OWNER, participants: [OWNER], budget_category },
  });
  await add('Brot', '4.00', 'food');
  await add('Kaese', '6.00', 'food');
  await add('Kino', '20.00', 'leisure');
  await add('Ohne', '1.00', null);
  const food = await call('GET', `/groups/${gid}/expenses?budget_category=food`, { actor: OWNER_A });
  assert.deepEqual(food.body.data.map((e) => e.title).sort(), ['Brot', 'Kaese']);
  const none = await call('GET', `/groups/${gid}/expenses?budget_category=none`, { actor: OWNER_A });
  assert.deepEqual(none.body.data.map((e) => e.title), ['Ohne']);
  const unknown = await call('GET', `/groups/${gid}/expenses?budget_category=casino`, { actor: OWNER_A });
  assert.equal(unknown.body.data.length, 4, 'ein unbekannter Schluessel filtert nicht still auf nichts');
  const balances = await call('GET', `/groups/${gid}/balances`, { actor: OWNER_A });
  assert.deepEqual(
    balances.body.data.budget_category_totals.map((r) => [r.budget_category, r.total]),
    [['leisure', '20.00'], ['food', '10.00'], [null, '1.00']],
  );
  assert.ok(Array.isArray(balances.body.data.category_totals), 'die alte Summe bleibt fuer die API');
});

test('Serie: budget_category wird gespeichert, ein PUT ohne sie laesst sie stehen, der Lauf bucht sie an die Ausgabe', async () => {
  const g = await call('POST', '/groups', { actor: OWNER_A, body: { name: 'Budget-Serie', type: 'general', default_currency: 'EUR' } });
  const gid = g.body.data.id;
  const created = await call('POST', `/groups/${gid}/recurring`, {
    actor: OWNER_A,
    body: { title: 'Miete', amount: '900.00', currency: 'EUR', frequency: 'monthly', next_run_date: '2099-01-05', payer_id: OWNER, participants: [OWNER], split_method: 'equal', budget_category: 'housing' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.data.id;
  assert.equal(db.prepare('SELECT budget_category FROM recurring_expenses WHERE id = ?').get(id).budget_category, 'housing');
  const kept = await call('PUT', `/recurring/${id}`, { actor: OWNER_A, body: { amount: '950.00' } });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  assert.equal(db.prepare('SELECT budget_category FROM recurring_expenses WHERE id = ?').get(id).budget_category, 'housing');
  const { generateRecurringExpense } = await import('../server/services/split-expenses-scheduler.js');
  const rule = db.prepare('SELECT * FROM recurring_expenses WHERE id = ?').get(id);
  db.transaction(() => generateRecurringExpense(db, rule))();
  assert.equal(db.prepare('SELECT budget_category FROM expenses WHERE recurring_rule_id = ?').get(id).budget_category, 'housing');
});

// ── Codex an #2364 (P2): eine Kategorie, die nur Aufteilungs-Ausgaben tragen ──
//
// Die Loeschsperre zaehlte nur Buchungen (`budget_entries`). Eine Kategorie,
// die nur eine Ausgabe der Aufteilung trug, liess sich loeschen - und danach
// lehnte jedes Speichern der Ausgabe mit 400 ab, weil der Editor die alte
// Kategorie mitschickt.
test('eine Budget-Kategorie, die nur Aufteilungs-Ausgaben oder Serien tragen, ist in Benutzung und laesst sich nicht loeschen', async () => {
  const { categoryInUseCount } = await import('../server/routes/budget/helpers.js');
  const { createBudgetApp } = await import('./budget-app.js');
  const insertCategory = db.prepare("INSERT INTO budget_categories (key, name, type, sort_order) VALUES (?, ?, 'expense', 900)");
  insertCategory.run('split_only_expense', 'Nur Aufteilung');
  insertCategory.run('split_only_series', 'Nur Serie');
  const g = await call('POST', '/groups', { actor: OWNER_A, body: { name: 'Loeschsperre', type: 'general', default_currency: 'EUR' } });
  const gid = g.body.data.id;
  const expense = await call('POST', `/groups/${gid}/expenses`, {
    actor: OWNER_A,
    body: { title: 'Kino', amount: '12.00', currency: 'EUR', split_method: 'equal', payer_id: OWNER, participants: [OWNER], budget_category: 'split_only_expense' },
  });
  assert.equal(expense.status, 201, JSON.stringify(expense.body));
  const series = await call('POST', `/groups/${gid}/recurring`, {
    actor: OWNER_A,
    body: { title: 'Abo', amount: '9.00', currency: 'EUR', frequency: 'monthly', next_run_date: '2099-01-01', payer_id: OWNER, participants: [OWNER], budget_category: 'split_only_series' },
  });
  assert.equal(series.status, 201, JSON.stringify(series.body));
  assert.equal(categoryInUseCount(db, 'split_only_expense'), 1, 'die Ausgabe zaehlt');
  assert.equal(categoryInUseCount(db, 'split_only_series'), 1, 'die Serie zaehlt');

  // At its real prefix with the central error handler (#2810).
  const budgetApp = await createBudgetApp({
    mount: ['budget'],
    auth: (req, _res, next) => { req.authUserId = OWNER; req.authRole = 'member'; req.session = { userId: OWNER, role: 'member' }; next(); },
  });
  const budgetServer = budgetApp.listen(0, '127.0.0.1');
  await new Promise((r) => budgetServer.on('listening', r));
  try {
    for (const key of ['split_only_expense', 'split_only_series']) {
      const res = await fetch(`http://127.0.0.1:${budgetServer.address().port}/api/v1/budget/categories/${key}`, { method: 'DELETE' });
      assert.equal(res.status, 409, `${key} ist in Benutzung`);
      assert.equal((await res.json()).reason, 'category_in_use');
      assert.ok(db.prepare('SELECT 1 FROM budget_categories WHERE key = ?').get(key), `${key} steht noch`);
    }
  } finally {
    await new Promise((r) => budgetServer.close(r));
  }
});

// Altbestand: geloescht vor der Sperre, oder per Migration 271 gemappt und
// spaeter geloescht. Der Editor schickt den Schluessel unveraendert mit - das
// darf das Speichern nicht brechen; eine NEUE Wahl bleibt streng.
test('ein unveraenderter, inzwischen geloeschter Kategorie-Schluessel bricht das Speichern einer Ausgabe oder Serie nicht', async () => {
  db.prepare("INSERT INTO budget_categories (key, name, type, sort_order) VALUES ('split_gone', 'Weg', 'expense', 901)").run();
  const g = await call('POST', '/groups', { actor: OWNER_A, body: { name: 'Altbestand', type: 'general', default_currency: 'EUR' } });
  const gid = g.body.data.id;
  const base = { title: 'Bus', amount: '3.00', currency: 'EUR', split_method: 'equal', payer_id: OWNER, participants: [OWNER] };
  const expense = await call('POST', `/groups/${gid}/expenses`, { actor: OWNER_A, body: { ...base, budget_category: 'split_gone' } });
  assert.equal(expense.status, 201, JSON.stringify(expense.body));
  const seriesBase = { title: 'Abo', amount: '9.00', currency: 'EUR', frequency: 'monthly', next_run_date: '2099-01-01', payer_id: OWNER, participants: [OWNER] };
  const series = await call('POST', `/groups/${gid}/recurring`, { actor: OWNER_A, body: { ...seriesBase, budget_category: 'split_gone' } });
  assert.equal(series.status, 201, JSON.stringify(series.body));
  // Wie vor der Sperre (oder nach Migration 271): die Kategorie ist weg, die Ausgaben tragen sie noch.
  db.prepare("DELETE FROM budget_categories WHERE key = 'split_gone'").run();

  const edited = await call('PUT', `/expenses/${expense.body.data.id}`, { actor: OWNER_A, body: whole({ ...base, amount: '4.00', budget_category: 'split_gone' }) });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(edited.body.data.budget_category, 'split_gone', 'der Schluessel bleibt, wie er war');
  const editedSeries = await call('PUT', `/recurring/${series.body.data.id}`, { actor: OWNER_A, body: { ...seriesBase, amount: '10.00', budget_category: 'split_gone' } });
  assert.equal(editedSeries.status, 200, JSON.stringify(editedSeries.body));

  const fresh = await call('POST', `/groups/${gid}/expenses`, { actor: OWNER_A, body: { ...base, title: 'Neu', budget_category: 'split_gone' } });
  assert.equal(fresh.status, 400, 'eine neue Ausgabe nimmt keinen unbekannten Schluessel');
  const freshSeries = await call('POST', `/groups/${gid}/recurring`, { actor: OWNER_A, body: { ...seriesBase, title: 'Neu', budget_category: 'split_gone' } });
  assert.equal(freshSeries.status, 400, 'eine neue Serie auch nicht');
  const other = await call('POST', `/groups/${gid}/expenses`, { actor: OWNER_A, body: { ...base, title: 'Zweite', budget_category: 'food' } });
  const moved = await call('PUT', `/expenses/${other.body.data.id}`, { actor: OWNER_A, body: whole({ ...base, budget_category: 'split_gone' }) });
  assert.equal(moved.status, 400, 'den geloeschten Schluessel neu waehlen bleibt verboten');
});

// Phase 0 section H (lint rule ERROR-TEXT): the create catch takes our
// own refusals AND every SQLite error, and guessed the status from the text
// (`message.includes('Internal')`). A database error therefore went out as a
// 400 carrying SQL text. A trigger that writes into a missing table breaks the
// insert the way a damaged schema would; the answer must be a 500 with a fixed
// sentence, never a 400 and never the table name.
test('POST expense: a database error is a 500 with a fixed sentence, never a 400 with SQL text', async () => {
  db.exec(`CREATE TRIGGER h_guard_broken AFTER INSERT ON expenses
    BEGIN INSERT INTO h_guard_missing_table (x) VALUES (1); END`);
  try {
    const r = await call('POST', `/groups/${GROUP}/expenses`, {
      actor: { id: OWNER, role: 'member' },
      body: { title: 'Broken', amount: '9.00', currency: 'EUR', split_method: 'equal', payer_id: OWNER, participants: [OWNER, MGR], expense_date: '2026-05-11' },
    });
    const text = JSON.stringify(r.body);
    assert.ok(!/h_guard_missing_table|no such table|SQLITE/i.test(text), `no SQL text in the answer: ${text}`);
    assert.equal(r.status, 500, `a database error is not the client's fault: ${text}`);
    assert.equal(r.body.code, 500);
    assert.equal(r.body.error, 'Internal server error.');
  } finally {
    db.exec('DROP TRIGGER IF EXISTS h_guard_broken');
  }
});

// Share weights have an upper bound in the schema, and the allocation knows no
// intermediate value that is not finite: a weight near the end of the number
// range turned a share into Infinity, and every list of the group failed on it.
test('shares: the schema bounds the weight on every way that takes one', async () => {
  const OWNER_A = { id: OWNER, role: 'member' };
  const gid = (await call('POST', '/groups', { actor: OWNER_A, body: { name: 'Weights', default_currency: 'EUR' } })).body.data.id;
  await call('POST', `/groups/${gid}/members`, { actor: OWNER_A, body: { user_id: MGR, role: 'guest' } });
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM expenses').get().n;
  const before = count();
  const base = { title: 'Weight', amount: '1.00', currency: 'EUR', split_method: 'shares', payer_id: OWNER, participants: [MGR] };
  const ok = await call('POST', `/groups/${gid}/expenses`, { actor: OWNER_A, body: { ...base, splits: [{ user_id: MGR, shares: 1_000_000 }] } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  for (const shares of [1_000_001, 1e308]) {
    const splits = [{ user_id: MGR, shares }];
    const refused = {
      'POST expense': await call('POST', `/groups/${gid}/expenses`, { actor: OWNER_A, body: { ...base, splits } }),
      'PUT expense': await call('PUT', `/expenses/${ok.body.data.id}`, { actor: OWNER_A, body: whole({ ...base, splits }) }),
      'POST recurring': await call('POST', `/groups/${gid}/recurring`, { actor: OWNER_A, body: { ...base, frequency: 'monthly', splits } }),
      'PATCH group': await call('PATCH', `/groups/${gid}`, { actor: OWNER_A, body: { default_split_method: 'shares', default_split_config: splits } }),
    };
    for (const [way, r] of Object.entries(refused)) {
      assert.equal(r.status, 400, `${way} with ${shares}: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.fields?.[0]?.rule, 'maximum', way);
    }
  }
  assert.equal(count(), before + 1, 'only the allowed one is stored');
  await call('DELETE', `/expenses/${ok.body.data.id}`, { actor: OWNER_A });
});

test('a stored share that is not a number of cents leaves the lists of the group readable, and editing repairs it', async () => {
  const OWNER_A = { id: OWNER, role: 'member' };
  const group = await call('POST', '/groups', { actor: OWNER_A, body: { name: 'Stored', default_currency: 'EUR' } });
  const gid = group.body.data.id;
  await call('POST', `/groups/${gid}/members`, { actor: OWNER_A, body: { user_id: MGR, role: 'guest' } });
  /** @param {string} title @param {string} amount */
  const book = async (title, amount) => (await call('POST', `/groups/${gid}/expenses`, {
    actor: OWNER_A, body: { title, amount, payer_id: OWNER, participants: [MGR] },
  })).body.data.id;
  await book('Good', '10.00');
  const bad = await book('Bad', '1.00');
  // What the allocation stored before the bound existed.
  const damage = () => {
    db.prepare('UPDATE expense_splits SET amount_minor = ? WHERE expense_id = ?').run(Infinity, bad);
    db.prepare("UPDATE expense_ledger_entries SET amount_minor = ? WHERE source_type = 'expense' AND source_id = ? AND user_id = ?").run(-Infinity, bad, MGR);
  };
  damage();
  /** @param {any[]} a @param {any[]} b */
  const byUser = (a, b) => a[0] - b[0];
  const net = async () => {
    const r = await call('GET', `/groups/${gid}/balances`, { actor: OWNER_A });
    assert.equal(r.status, 200, `balances: ${JSON.stringify(r.body)}`);
    return r.body.data;
  };
  const list = await call('GET', `/groups/${gid}/expenses`, { actor: OWNER_A });
  assert.equal(list.status, 200, `list: ${JSON.stringify(list.body)}`);
  const row = list.body.data.find((/** @type {any} */ e) => e.id === bad);
  assert.deepEqual([row.amount, row.splits[0].amount_minor, row.splits[0].amount], ['1.00', 0, '0.00']);
  const dashboard = await call('GET', '/dashboard', { actor: { id: MGR, role: 'member' } });
  assert.equal(dashboard.status, 200, `dashboard: ${JSON.stringify(dashboard.body)}`);
  // The expense counts for nobody until it is corrected, so the group stays balanced.
  const damaged = await net();
  assert.deepEqual(damaged.balances.map((/** @type {any} */ b) => [b.user_id, b.net]).sort(byUser), [[OWNER, '10.00'], [MGR, '-10.00']]);
  assert.deepEqual(damaged.member_totals.map((/** @type {any} */ t) => [t.user_id, t.paid, t.share]).sort(byUser), [[OWNER, '10.00', '0.00'], [MGR, '0.00', '10.00']]);
  const { openBalancesForUser } = await import('../server/services/split-expenses.js');
  assert.equal(openBalancesForUser(db, MGR).positions.find((/** @type {any} */ p) => p.groupId === gid)?.amount, '10.00');

  const edited = await call('PUT', `/expenses/${bad}`, { actor: OWNER_A, body: whole({ title: 'Bad', amount: '1.00', currency: 'EUR', payer_id: OWNER, participants: [MGR] }) });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.deepEqual((await net()).balances.map((/** @type {any} */ b) => b.net).sort(), ['-11.00', '11.00']);

  damage();
  const removed = await call('DELETE', `/expenses/${bad}`, { actor: OWNER_A });
  assert.ok(removed.status < 300, JSON.stringify(removed.body));
  assert.deepEqual((await net()).balances.map((/** @type {any} */ b) => b.net).sort(), ['-10.00', '10.00']);
});

test('a group whose bookings add up past 2^63 still answers with its balances', async () => {
  const OWNER_A = { id: OWNER, role: 'member' };
  const created = await call('POST', '/groups', { actor: OWNER_A, body: { name: 'Huge', type: 'household', default_currency: 'EUR' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const groupId = created.body.data.id;
  const joined = await call('POST', `/groups/${groupId}/members`, { actor: OWNER_A, body: { user_id: MEM } });
  assert.ok(joined.status < 300, JSON.stringify(joined.body));
  const max = '90071992547409.91';
  const one = await call('POST', `/groups/${groupId}/expenses`, {
    actor: OWNER_A, body: { title: 'Max', amount: max, payer_id: OWNER, participants: [MEM], split_method: 'equal' },
  });
  assert.equal(one.status, 201, JSON.stringify(one.body));
  // The same expense 1 100 times: each amount is allowed, the sum leaves the 64-bit range.
  const copies = 1_099;
  db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
    INSERT INTO expense_ledger_entries (group_id, source_type, source_id, user_id, counterparty_id, amount_minor, currency, memo, created_by)
    SELECT group_id, source_type, source_id, user_id, counterparty_id, amount_minor, currency, memo, created_by
    FROM expense_ledger_entries, n WHERE group_id = ?`).run(copies, groupId);
  const cols = db.prepare("SELECT name FROM pragma_table_info('expenses') WHERE name <> 'id'").all().map((/** @type {any} */ c) => c.name).join(', ');
  db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
    INSERT INTO expenses (${cols}) SELECT ${cols} FROM expenses, n WHERE id = ?`).run(copies, one.body.data.id);
  // Each copy with the share of the first: the shares add up past the range as well.
  const splitCols = db.prepare("SELECT name FROM pragma_table_info('expense_splits') WHERE name NOT IN ('id', 'expense_id')").all().map((/** @type {any} */ c) => c.name).join(', ');
  db.prepare(`INSERT INTO expense_splits (expense_id, ${splitCols})
    SELECT e.id, ${splitCols.split(', ').map((/** @type {string} */ name) => `s.${name}`).join(', ')} FROM expenses e JOIN expense_splits s ON s.expense_id = @first
    WHERE e.group_id = @groupId AND e.id <> @first`).run({ first: one.body.data.id, groupId });

  const balances = await call('GET', `/groups/${groupId}/balances`, { actor: OWNER_A });
  assert.equal(balances.status, 200, JSON.stringify(balances.body));
  const net = new Map(balances.body.data.balances.map((/** @type {any} */ b) => [b.user_id, b.net_minor]));
  const expected = 1_100 * Number.MAX_SAFE_INTEGER;
  assert.ok(Math.abs(net.get(OWNER) - expected) < expected / 1e12, String(net.get(OWNER)));
  assert.equal(net.get(OWNER), -net.get(MEM));
  assert.equal(balances.body.data.simplified_debts.length, 1);
  assert.equal(balances.body.data.category_totals.length, 1);
  const totals = new Map(balances.body.data.member_totals.map((/** @type {any} */ t) => [t.user_id, t]));
  assert.ok(Math.abs(totals.get(OWNER).paid_minor - expected) < expected / 1e12, String(totals.get(OWNER).paid_minor));
  assert.ok(Math.abs(totals.get(MEM).share_minor - expected) < expected / 1e12, String(totals.get(MEM).share_minor));
  const dashboard = await call('GET', '/dashboard', { actor: OWNER_A });
  assert.equal(dashboard.status, 200, JSON.stringify(dashboard.body));
  db.prepare('DELETE FROM expense_groups WHERE id = ?').run(groupId);
});

// --------------------------------------------------------------------------
// What an account of a group may set, and for how long its right counts
// --------------------------------------------------------------------------
/** A group of OWNER with MGR as its admin and MEM as a member. @param {string} name */
async function sharedGroup(name) {
  const owner = { id: OWNER, role: 'member' };
  const g = await call('POST', '/groups', { actor: owner, body: { name, type: 'household', default_currency: 'EUR' } });
  assert.equal(g.status, 201);
  const gid = g.body.data.id;
  for (const [uid, role] of [[MGR, 'admin'], [MEM, 'guest']]) {
    assert.equal((await call('POST', `/groups/${gid}/members`, { actor: owner, body: { user_id: uid, role } })).status, 201);
  }
  return gid;
}
const roleIn = (/** @type {number} */ gid, /** @type {number} */ uid) => /** @type {any} */ (db.prepare('SELECT role FROM expense_group_members WHERE group_id = ? AND user_id = ?').get(gid, uid))?.role;

test('adding the owner of a group again keeps the owner', async () => {
  const gid = await sharedGroup('Owner stays');
  const manager = { id: MGR, role: 'member' };
  const again = await call('POST', `/groups/${gid}/members`, { actor: manager, body: { user_id: OWNER, role: 'guest' } });
  assert.deepEqual([again.status, again.body.data?.role], [201, 'owner']);
  assert.equal(roleIn(gid, OWNER), 'owner');
  assert.equal((await call('DELETE', `/groups/${gid}/members/${OWNER}`, { actor: manager })).status, 400);
  assert.equal((await call('POST', `/groups/${gid}/members`, { actor: manager, body: { user_id: MEM, role: 'admin' } })).body.data.role, 'admin', 'every other role still changes');
  assert.equal(roleIn(gid, MEM), 'admin');
});

test('a guest account neither links a document nor sees one on an expense', async () => {
  const gid = await sharedGroup('Guest and documents');
  const guest = mkUser('guest-documents');
  db.prepare("INSERT INTO expense_group_members (group_id, user_id, role) VALUES (?, ?, 'guest')").run(gid, guest);
  db.prepare('INSERT INTO split_expense_guest_users (user_id, group_id, created_by) VALUES (?, ?, ?)').run(guest, gid, OWNER);
  const doc = db.prepare(`
    INSERT INTO family_documents (name, category, visibility, original_name, mime_type, file_size, content_data, created_by)
    VALUES ('Contract', 'finance', 'family', 'contract.pdf', 'application/pdf', 999, 'data:application/pdf;base64,AA==', ?)
  `).run(OWNER).lastInsertRowid;
  const asGuest = { id: guest, role: 'member' };
  const body = { title: 'Taxi', amount: '10.00', currency: 'EUR', participants: [guest, OWNER] };

  const linked = await call('POST', `/groups/${gid}/expenses`, { actor: asGuest, body: { ...body, attachment_document_ids: [doc] } });
  assert.deepEqual([linked.status, linked.body.reason], [403, 'cross_module_access'], JSON.stringify(linked.body));
  const plain = await call('POST', `/groups/${gid}/expenses`, { actor: asGuest, body });
  assert.equal(plain.status, 201);
  const edit = await call('PUT', `/expenses/${plain.body.data.id}`, { actor: asGuest, body: whole({ ...body, attachment_document_ids: [doc] }) });
  assert.equal(edit.status, 403);
  const paid = await call('POST', `/groups/${gid}/settlements`, { actor: asGuest, body: { payer_id: guest, payee_id: OWNER, amount: '1.00', currency: 'EUR', proof_document_id: doc } });
  assert.ok(paid.status === 403 || (paid.body.data && paid.body.data.proof_document_id == null), JSON.stringify(paid.body));

  const own = await call('POST', `/groups/${gid}/expenses`, { actor: { id: OWNER, role: 'member' }, body: { ...body, title: 'With receipt', attachment_document_ids: [doc] } });
  assert.equal(own.body.data.attachments[0].name, 'Contract', 'a member links as before');
  for (const path of [`/groups/${gid}/expenses`, `/groups/${gid}`, '/search?q=receipt']) {
    assert.doesNotMatch(JSON.stringify((await call('GET', path, { actor: asGuest })).body), /Contract|contract\.pdf/, path);
  }
  const list = await call('GET', `/groups/${gid}/expenses`, { actor: asGuest });
  assert.equal(list.body.data.find((/** @type {any} */ e) => e.title === 'With receipt').attachments, null, 'not said, as without the right to documents');
});

test('the exchange data of an expense are small, a stored larger one can still be saved again', async () => {
  const gid = await sharedGroup('Exchange data');
  const actorOwner = { id: OWNER, role: 'member' };
  const body = { title: 'Taxi', amount: '10.00', currency: 'EUR', participants: [OWNER, MEM] };
  const large = { rate: '0.9', note: 'x'.repeat(5000) };
  assert.equal((await call('POST', `/groups/${gid}/expenses`, { actor: actorOwner, body: { ...body, exchange_snapshot: large } })).status, 400);
  const small = { rate: '0.9', source: { name: 'manual', date: '2026-12-22' } };
  const made = await call('POST', `/groups/${gid}/expenses`, { actor: actorOwner, body: { ...body, exchange_snapshot: small } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.data.id;
  assert.equal((await call('PUT', `/expenses/${id}`, { actor: actorOwner, body: whole({ ...body, exchange_snapshot: large }) })).status, 400);
  db.prepare('UPDATE expenses SET exchange_snapshot = ? WHERE id = ?').run(JSON.stringify(large), id);
  assert.equal((await call('PUT', `/expenses/${id}`, { actor: actorOwner, body: whole({ ...body, title: 'Taxi home', exchange_snapshot: large }) })).status, 200);
});

test('a series starts in this century', async () => {
  const gid = await sharedGroup('Start of a series');
  const actorOwner = { id: OWNER, role: 'member' };
  const body = { title: 'Rent', amount: '10.00', frequency: 'weekly' };
  for (const date of ['1000-01-01', '0001-01-01', '1999-12-31']) {
    assert.equal((await call('POST', `/groups/${gid}/recurring`, { actor: actorOwner, body: { ...body, next_run_date: date } })).status, 400, date);
  }
  const made = await call('POST', `/groups/${gid}/recurring`, { actor: actorOwner, body: { ...body, next_run_date: '2000-01-01', missed: 'skip' } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal((await call('PUT', `/recurring/${made.body.data.id}`, { actor: actorOwner, body: { next_run_date: '1000-01-01' } })).status, 400);
});

test('a run books for everybody, however much one account has overdue', async () => {
  const { processDueRecurringExpenses } = await import('../server/services/split-expenses-scheduler.js');
  const shared = await sharedGroup('Backlog');
  const other = await sharedGroup('Another group');
  db.prepare('UPDATE recurring_expenses SET paused_at = ? WHERE paused_at IS NULL').run('2026-01-01T00:00:00Z');
  const series = (/** @type {number} */ gid, /** @type {any} */ by, /** @type {string} */ title, /** @type {string} */ date) => db.prepare(`
    INSERT INTO recurring_expenses (group_id, title, amount_minor, currency, payer_id, split_method, split_snapshot, frequency, next_run_date, anchor_day, created_by)
    VALUES (?, ?, 100, 'EUR', ?, 'equal', ?, 'weekly', ?, 1, ?)
  `).run(gid, title, by, JSON.stringify({ participants: [by], splits: [] }), date, by);
  for (let i = 0; i < 120; i++) series(shared, MEM, `old ${i}`, '2020-01-01');
  series(shared, OWNER, 'Rent', '2026-03-01');
  series(other, OWNER, 'Power', '2026-03-01');
  assert.equal(processDueRecurringExpenses(db, '2026-03-01').generated, 100);
  const booked = db.prepare("SELECT title FROM expenses WHERE recurring_rule_id IS NOT NULL AND expense_date = '2026-03-01' AND group_id IN (?, ?) ORDER BY title").all(shared, other).map((/** @type {any} */ r) => r.title);
  assert.deepEqual(booked, ['Power', 'Rent']);
});

test('a right taken while the password is hashed creates neither guest nor contact', async () => {
  const gid = await sharedGroup('Right taken');
  const count = () => /** @type {any} */ (db.prepare('SELECT COUNT(*) AS n FROM users').get()).n;
  const access = (/** @type {any} */ id, /** @type {string} */ module) => db.prepare("INSERT INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access) VALUES ('user', ?, 'module', ?, 'none')").run(String(id), module);
  const contact = db.prepare("INSERT INTO contacts (name, category) VALUES ('Free contact', 'misc')").run().lastInsertRowid;
  const guest = { display_name: 'New guest', password: 'guest-pass-123' };
  const routes = /** @type {[string, object][]} */ ([[`/groups/${gid}/guests`, guest], [`/groups/${gid}/members`, { contact_id: contact }]]);

  const cases = /** @type {[string, number, (id: any) => unknown][]} */ ([
    ['deactivated', 401, (id) => db.prepare("UPDATE users SET deactivated_at = '2026-01-01T00:00:00Z' WHERE id = ?").run(id)],
    ['budget taken', 403, (id) => access(id, 'budget')],
  ]);
  for (const [what, status, take] of cases) {
    for (const [path, body] of routes) {
      const manager = mkUser(`manager-${what.slice(0, 4)}-${path.slice(-4)}`);
      db.prepare("INSERT INTO expense_group_members (group_id, user_id, role) VALUES (?, ?, 'admin')").run(gid, manager);
      const before = count();
      const res = await call('POST', path, { actor: { id: manager, role: 'member', meanwhile: () => take(manager) }, body });
      assert.deepEqual([res.status, count()], [status, before], `${what} ${path} ${JSON.stringify(res.body)}`);
    }
  }
  // The contact right counts for the contact only.
  const manager = mkUser('manager-contacts');
  db.prepare("INSERT INTO expense_group_members (group_id, user_id, role) VALUES (?, ?, 'admin')").run(gid, manager);
  const res = await call('POST', `/groups/${gid}/members`, { actor: { id: manager, role: 'member', meanwhile: () => access(manager, 'contacts') }, body: { contact_id: contact } });
  assert.equal(res.status, 403, JSON.stringify(res.body));
  // An administrator of the household who is not in the group, demoted meanwhile.
  const boss = mkUser('boss', 'admin');
  const demoted = await call('POST', `/groups/${gid}/guests`, { actor: { id: boss, role: 'admin', meanwhile: () => db.prepare("UPDATE users SET role = 'member' WHERE id = ?").run(boss) }, body: guest });
  assert.ok([403, 404].includes(demoted.status), JSON.stringify(demoted.body));
  assert.equal(/** @type {any} */ (db.prepare('SELECT family_user_id FROM contacts WHERE id = ?').get(contact)).family_user_id, null);
  as(OWNER);
});

test('teardown: Server schließen', async () => {
  await new Promise((r) => server.close(r));
});
