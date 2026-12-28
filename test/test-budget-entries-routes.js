/**
 * Test: Budget-Eintrags-Routen (Härtung)
 * Zweck: End-to-End über den echten Budget-Router (server/routes/budget.js →
 *        routes/budget/entries.js) - die untertestete Eintrags-Schicht. Die
 *        Basis-CRUD deckt test-notes-contacts-budget.js ab, Scope/Sichtbarkeit
 *        test-budget-routes-scope.js; hier gezielt die offenen Blöcke:
 *          - GET /summary (Monatsaggregation + byCategory, 400)
 *          - GET /export (CSV, BOM, Formel-Injection-Schutz, resolveExportRange)
 *          - GET / (month-400, category-/account_id-Filter, loan_id-Drilldown)
 *          - POST / (subcategory-400, account-not-found-400, virtuelles Budget)
 *          - PUT /:id (404, subcategory-400, Konto setzen/entfernen, virtuelles
 *            Budget, Loan-Payment-Kopplung: Richtung setzt das Vorzeichen (#859),
 *            Rest-Grenze + Sync)
 *          - DELETE /:id (404, Loan-Payment-Cascade + refreshLoanStatus,
 *            Skip-Markierung bei Instanz-Löschung)
 *          - PUT /:id/series (404, not-recurring-400, Parent-Update, Sichtbarkeits-
 *            Propagation auf ALLE Instanzen, Konto der Serie inkl. Haushaltszone
 *            und Nicht-Rückwirkung, Neuaufbau NUR bei geändertem Rhythmus, 403)
 *          - DELETE /:id/series (404, not-recurring-400, Parent + Instanzen weg, 403)
 *
 *        Systemuhr: PUT /:id/series schneidet bei HEUTE in der Haushaltszone
 *        (todayKey(db), #829 - nicht der Serverzone, #973). Statt die Uhr zu
 *        fixieren werden Extremdaten genutzt: 2000-01 (immer < heute) und
 *        2099-12 (immer >= heute). Was hinter dem Schnitt liegt, wird seit
 *        v2.64.2 AKTUALISIERT statt gelöscht - gelöscht wird nur noch, wenn
 *        sich der Rhythmus ändert und die Termine deshalb anderswo liegen.
 *        Die zwei Tests, die die Zone selbst messen, rechnen mit der echten
 *        Uhr, weil nur die Lage "heute, aber je nach Zone anderer Tag" den
 *        Fehler trägt; sie überspringen sich im seltenen Fenster, in dem beide
 *        Zonen denselben Tag zeigen, statt ohne Messung grün zu sein.
 *        Die sicherheitskritische Sichtbarkeits-Propagation ist datumsunabhängig
 *        und wird separat geprüft.
 * Ausführen: node --test test/test-budget-entries-routes.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createBudgetApp } from './budget-app.js';
import { shiftDateKey, todayKey } from '../server/utils/timezone.js';

const dbmod = await import('../server/db.js');
const { lockDocumentDeletes, unlockDocumentDeletes } = await import('../server/services/document-deletion-lock.js');
const db = dbmod.get();

const A = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('a','A','x','member')").run().lastInsertRowid;
const B = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('b','B','x','member')").run().lastInsertRowid;
const ADMIN = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('admin','Admin','x','admin')").run().lastInsertRowid;

function setMode(mode) {
  db.prepare(`INSERT INTO sync_config (key, value) VALUES ('budget_mode', ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(mode);
}
setMode('shared'); // Default für die meisten Tests; 403-Tests schalten lokal auf personal.

let actor = { id: A, role: 'member' };
// At their real prefix with the central error handler (#2810): validateRequest()
// finds its operation by the mount and answers through next(err).
const app = await createBudgetApp({
  mount: ['budget'],
  auth: (req, _res, next) => { req.authUserId = actor.id; req.authRole = actor.role; req.session = { userId: actor.id }; next(); },
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));
test.after(() => server.close());
// Modus deterministisch auf den shared-Default zurücksetzen, damit ein Fehlschlag in
// einem personal-Modus-Test den budget_mode nicht in Folgetests leakt.
test.afterEach(() => setMode('shared'));

/**
 * @param {*} method
 * @param {*} route
 * @param {{ as?: { id: number, role: string }, body?: object }} [options]
 */
async function call(method, route, { as = { id: A, role: 'member' }, body } = {}) {
  actor = as;
  const headers = {};
  let payload;
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(`${baseUrl}/api/v1/budget${route}`, { method, headers, body: payload });
  const ct = res.headers.get('content-type') || '';
  // arrayBuffer statt text(): res.text() strippt ein führendes BOM (U+FEFF) beim
  // WHATWG-Decode; für den CSV-BOM-Check muss der rohe Body erhalten bleiben.
  const text = Buffer.from(await res.arrayBuffer()).toString('utf8');
  let json = null;
  if (ct.includes('application/json')) { try { json = JSON.parse(text); } catch { /* leer */ } }
  return { status: res.status, body: json, text, contentType: ct, disposition: res.headers.get('content-disposition') || '' };
}

// Direkter Eintrags-Insert (umgeht die POST-Validierung für Fixtures).
function insertEntry(fields) {
  const f = {
    title: 'x', amount: -10, category: 'food', subcategory: '', date: '2030-01-10',
    is_recurring: 0, recurrence_rule: null, recurrence_interval: 'monthly',
    recurrence_virtual: 0, recurrence_full_amount: null, recurrence_parent_id: null,
    is_pending: 0,
    account_id: null, created_by: A, owner_id: A, visibility: 'shared', ...fields,
  };
  return db.prepare(`
    INSERT INTO budget_entries
      (title, amount, category, subcategory, date, is_recurring, recurrence_rule,
       recurrence_interval, recurrence_virtual, recurrence_full_amount, recurrence_parent_id,
       is_pending, account_id, created_by, owner_id, visibility)
    VALUES (@title,@amount,@category,@subcategory,@date,@is_recurring,@recurrence_rule,
       @recurrence_interval,@recurrence_virtual,@recurrence_full_amount,@recurrence_parent_id,
       @is_pending,@account_id,@created_by,@owner_id,@visibility)
  `).run(f).lastInsertRowid;
}

// ── GET /summary ────────────────────────────────────────────────────────────────
test('GET /summary: ungültiger Monat → 400', async () => {
  const r = await call('GET', '/summary?month=2030-13-01');
  assert.equal(r.status, 400);
  // Seit #2810 die Absage des Schemas, die den Parameter nennt.
  assert.deepEqual(r.body.fields, [{ path: 'query/month', rule: 'pattern' }]);
});

test('GET /summary: aggregiert income/expenses/balance + byCategory', async () => {
  insertEntry({ title: 'salary', amount: 100, category: 'food', date: '2030-03-05' });
  insertEntry({ title: 'lunch', amount: -30, category: 'food', date: '2030-03-06' });
  insertEntry({ title: 'gas', amount: -20, category: 'transport', date: '2030-03-07' });
  const r = await call('GET', '/summary?month=2030-03');
  assert.equal(r.status, 200);
  assert.equal(r.body.data.income, 100);
  assert.equal(r.body.data.expenses, -50);
  assert.equal(r.body.data.balance, 50);
  // byCategory nach |Summe| absteigend: food (net 70) vor transport (net -20).
  assert.deepEqual(r.body.data.byCategory.map((c) => c.category), ['food', 'transport']);
  const food = r.body.data.byCategory.find((c) => c.category === 'food');
  assert.equal(food.income, 100);
  assert.equal(food.expenses, -30);
  assert.equal(food.total, 70);
});

test('GET /summary: Savings has its own chart bar under the stored Financials category', async () => {
  const id = insertEntry({ amount: -125, category: 'financial_other', subcategory: 'saving', date: '2042-01-10' });
  insertEntry({ amount: -10, category: 'financial_other', subcategory: '', date: '2042-01-10' });
  insertEntry({ amount: -50, category: 'financial_other', subcategory: 'saving', date: '2042-01-10', is_pending: 1 });
  const r = await call('GET', '/summary?month=2042-01');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.byCategory, [
    { category: '__saving__', income: 0, expenses: -125, total: -125 },
    { category: 'financial_other', income: 0, expenses: -10, total: -10 },
  ]);
  assert.equal(r.body.data.expenses, -135);
  assert.equal(db.prepare('SELECT category FROM budget_entries WHERE id = ?').get(id).category, 'financial_other');
});

test('GET /summary: Savings chart grouping preserves hidden category details', async () => {
  setMode('personal');
  insertEntry({ amount: -125, category: 'financial_other', subcategory: 'saving', date: '2042-02-10', created_by: B, owner_id: B, visibility: 'shared_amount' });
  const r = await call('GET', '/summary?month=2042-02&scope=household');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.byCategory, [
    { category: '__private__', income: 0, expenses: -125, total: -125 },
  ]);
});

test('salary and an account transfer keep income, spending, and account balances distinct', async () => {
  const from = (await call('POST', '/accounts', { body: { name: 'Transfer source', type: 'checking', starting_balance: 0 } })).body.data;
  const to = (await call('POST', '/accounts', { body: { name: 'Transfer target', type: 'savings', starting_balance: 0 } })).body.data;
  insertEntry({ title: 'Salary', amount: 1000, category: 'Erwerbseinkommen', date: '2042-03-01', account_id: from.id });
  const transfer = await call('POST', '/transfers', { body: {
    title: 'Save', amount: 10, date: '2042-03-01', from_account_id: from.id, to_account_id: to.id,
  } });
  assert.equal(transfer.status, 201);
  const r = await call('GET', '/summary?month=2042-03');
  assert.equal(r.status, 200);
  const summary = r.body.data;
  assert.equal(summary.income, 1000);
  assert.equal(summary.expenses, 0);
  assert.equal(summary.balance, 1000);
  assert.equal(summary.transfers, 10);
  assert.deepEqual(summary.byCategory.find(c => c.category === '__saving__'),
    { category: '__saving__', income: 0, expenses: 0, total: 0, transfers: 10 });
  assert.equal(summary.byCategory.some(c => c.category === 'Geschenke & Transfers'), false);
  const stats = (await call('GET', '/stats?range=month&anchor=2042-03-01')).body.data;
  assert.deepEqual(stats.totals, { income: 1000, expenses: 0, balance: 1000 });
  assert.equal(stats.series.reduce((sum, row) => sum + row.income, 0), 1000);
  assert.equal(stats.series.reduce((sum, row) => sum + row.expenses, 0), 0);
  assert.equal(stats.byCategory.some(c => c.category === 'financial_other'), false);
  const plans = (await call('GET', '/plans?month=2042-03')).body.data;
  assert.equal(plans.totalActual, 0);
  const accounts = (await call('GET', '/accounts')).body.data.accounts;
  assert.equal(accounts.find(a => a.id === from.id).projected_balance, 990);
  assert.equal(accounts.find(a => a.id === to.id).projected_balance, 10);
  for (const [account, income, transfers] of [[from, 1000, 10], [to, 0, 0]]) {
    const filtered = await call('GET', `/summary?month=2042-03&account_id=${account.id}`);
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.data.income, income);
    assert.equal(filtered.body.data.expenses, 0, 'a transfer is not account spending');
    assert.equal(filtered.body.data.balance, income, 'a transfer is not account income');
    assert.equal(filtered.body.data.transfers, transfers, 'only outflows from the selected account count');
    assert.equal(filtered.body.data.byCategory.reduce((sum, row) => sum + (row.transfers ?? 0), 0), transfers);
  }
});

test('GET /summary?account_id: Bilanz und Kategorien folgen dem Kontofilter der Liste', async () => {
  // Re-Critique 2026-10-17: das Hauptbuch zeigte Konto "Visa", die Seitenleiste
  // daneben weiter Saldo und Kategorien des ganzen Haushalts.
  const visa = db.prepare("INSERT INTO budget_accounts (name, created_by) VALUES ('Visa', ?)").run(A).lastInsertRowid;
  const giro = db.prepare("INSERT INTO budget_accounts (name, created_by) VALUES ('Giro-Summe', ?)").run(A).lastInsertRowid;
  insertEntry({ title: 'Gehalt', amount: 3000, category: 'income_salary', date: '2047-04-01', account_id: giro });
  insertEntry({ title: 'Tanken', amount: -60, category: 'transport', date: '2047-04-02', account_id: visa });
  insertEntry({ title: 'Kino', amount: -25, category: 'leisure', date: '2047-04-03', account_id: visa });
  insertEntry({ title: 'Offen', amount: -40, category: 'leisure', date: '2047-04-04', account_id: visa, is_pending: 1 });
  insertEntry({ title: 'Bar', amount: -10, category: 'food', date: '2047-04-05' });

  const r = await call('GET', `/summary?month=2047-04&account_id=${visa}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.data.income, 0, 'das Gehalt lief ueber ein anderes Konto');
  assert.equal(r.body.data.expenses, -85);
  assert.equal(r.body.data.balance, -85);
  assert.deepEqual(r.body.data.byCategory.map((c) => c.category).sort(), ['leisure', 'transport']);
  assert.equal(r.body.data.pending.count, 1, 'Offenes zaehlt nur, was ueber das Konto laeuft');

  const alle = await call('GET', '/summary?month=2047-04');
  assert.equal(alle.body.data.balance, 2905, 'ohne Filter bleibt es der ganze Haushalt');
  // Bis #2810 filterte ein unbrauchbarer Filter still nicht; jetzt ist er eine Absage.
  const unsinn = await call('GET', '/summary?month=2047-04&account_id=abc');
  assert.equal(unsinn.status, 400);
  assert.deepEqual(unsinn.body.fields, [{ path: 'query/account_id', rule: 'type' }]);
});

test('GET /summary?account_id: eingehende Umbuchungen stehen getrennt neben den ausgehenden (#2207)', async () => {
  // Gefiltert auf das Zielkonto stand eine eingehende Umbuchung in der Liste
  // und im Kontostand, aber in keiner Karte: `transfers` zaehlt nur Abgaenge.
  const giro = (await call('POST', '/accounts', { body: { name: 'Giro 2207', type: 'checking', starting_balance: 0 } })).body.data;
  const spar = (await call('POST', '/accounts', { body: { name: 'Spar 2207', type: 'savings', starting_balance: 0 } })).body.data;
  insertEntry({ title: 'Gehalt', amount: 2000, category: 'income_salary', date: '2043-05-01', account_id: giro.id });
  for (const [amount, fromId, toId] of [[500, spar.id, giro.id], [200, giro.id, spar.id]]) {
    const r = await call('POST', '/transfers', { body: { title: 'Umbuchung', amount, date: '2043-05-02', from_account_id: fromId, to_account_id: toId } });
    assert.equal(r.status, 201);
  }

  const g = (await call('GET', `/summary?month=2043-05&account_id=${giro.id}`)).body.data;
  assert.equal(g.transfers_in, 500, 'die eingehende Umbuchung zaehlt auf dem Zielkonto');
  assert.equal(g.transfers, 200, 'ausgehend bleibt wie bisher');
  assert.equal(g.balance, 2000, 'die Bilanz bleibt Einnahmen minus Ausgaben');
  const s = (await call('GET', `/summary?month=2043-05&account_id=${spar.id}`)).body.data;
  assert.equal(s.transfers_in, 200);
  assert.equal(s.transfers, 500);
  assert.equal(s.balance, 0);

  const alle = (await call('GET', '/summary?month=2043-05')).body.data;
  assert.equal('transfers_in' in alle, false, 'ohne Kontofilter bleibt die Antwort wie sie war');
  assert.equal(alle.transfers, 700);

  // Eine private Umbuchung von B auf dasselbe Konto sieht A nicht und zaehlt sie nicht.
  setMode('personal');
  const priv = await call('POST', '/transfers', { as: { id: B, role: 'member' }, body: { title: 'Privat', amount: 80, date: '2043-05-03', from_account_id: spar.id, to_account_id: giro.id, visibility: 'private' } });
  assert.equal(priv.status, 201);
  for (const scope of ['mine', 'household']) {
    const gA = (await call('GET', `/summary?month=2043-05&account_id=${giro.id}&scope=${scope}`)).body.data;
    assert.equal(gA.transfers_in, 500, `fremde private Umbuchungen zaehlen nicht (${scope})`);
  }
  const gB = (await call('GET', `/summary?month=2043-05&account_id=${giro.id}&scope=mine`, { as: { id: B, role: 'member' } })).body.data;
  assert.equal(gB.transfers_in, 80, 'die eigene private Umbuchung zaehlt fuer B');
});

// ── GET /export ─────────────────────────────────────────────────────────────────
test('GET /export: CSV mit BOM, Header und Zeilen (month-Range)', async () => {
  insertEntry({ title: 'Kaffee', amount: -4.5, category: 'food', date: '2031-02-10' });
  const r = await call('GET', '/export?month=2031-02');
  assert.equal(r.status, 200);
  assert.match(r.contentType, /text\/csv/);
  assert.match(r.disposition, /budget-2031-02\.csv/);
  assert.equal(r.text.charCodeAt(0), 0xFEFF, 'BOM (U+FEFF) vorangestellt');
  assert.match(r.text, /Date,Title,Amount,Category,Subcategory,Recurring,Status,Created by,Currency\n/);
  assert.match(r.text, /"Kaffee"/);
  // Punkt-Dezimal ohne Tausendertrennung (#521): in einem komma-getrennten CSV
  // wäre ein Komma-Dezimaltrenner ein zweites Feldtrennzeichen und würde die
  // Betragsspalte zerreißen. Die Datenzeile muss exakt 9 Felder behalten.
  assert.match(r.text, /-4\.50/, 'Betrag mit Dezimalpunkt');
  const dataLine = r.text.replace(/^﻿/, '').trim().split('\n')[1];
  assert.equal(dataLine.split(',').length, 9, 'Betrag erzeugt kein zusätzliches CSV-Feld');
  assert.match(dataLine, /,EUR$/, 'die Waehrung des Betrags steht am Ende der Zeile (#3785)');
  assert.match(dataLine, /,Booked,/, 'eine erfolgte Buchung ist als solche ausgewiesen (#637)');
});

test('GET /export: eine erwartete Buchung bleibt drin, aber gekennzeichnet', async () => {
  insertEntry({ title: 'Erwartet', amount: -12, category: 'food', date: '2031-03-10', is_pending: 1 });
  const r = await call('GET', '/export?month=2031-03');
  const dataLine = r.text.replace(/^﻿/, '').trim().split('\n')[1];
  assert.match(dataLine, /,Expected,/, 'im Beleg darf sie nicht wie eine erfolgte aussehen');
});

test('GET /export: schützt vor CSV-Formel-Injection (führendes =)', async () => {
  insertEntry({ title: '=SUM(A1:A9)', amount: -1, category: 'food', date: '2031-03-10' });
  const r = await call('GET', '/export?from=2031-03-01&to=2031-03-31');
  assert.equal(r.status, 200);
  assert.match(r.disposition, /budget-2031-03-01_2031-03-31\.csv/, 'from/to-Range im Dateinamen');
  assert.match(r.text, /"'=SUM\(A1:A9\)"/, 'gefährlicher Titel wird mit \' entschärft');
});

// ── GET / (Liste): Filter + Drilldown ────────────────────────────────────────────
test('GET /: ungültiger Monat ohne loan_id → 400', async () => {
  const r = await call('GET', '/?month=nope');
  assert.equal(r.status, 400);
});

test('GET /: category-Filter grenzt die Liste ein', async () => {
  insertEntry({ title: 'food-a', amount: -5, category: 'food', date: '2032-04-10' });
  insertEntry({ title: 'trans-a', amount: -5, category: 'transport', date: '2032-04-11' });
  const r = await call('GET', '/?month=2032-04&category=transport');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map((e) => e.title), ['trans-a']);
});

test('GET /: account_id-Filter grenzt auf ein Konto ein', async () => {
  const acc = db.prepare("INSERT INTO budget_accounts (name, created_by) VALUES ('Giro', ?)").run(A).lastInsertRowid;
  insertEntry({ title: 'with-acc', amount: -7, category: 'food', date: '2032-05-10', account_id: acc });
  insertEntry({ title: 'no-acc', amount: -7, category: 'food', date: '2032-05-11' });
  const r = await call('GET', `/?month=2032-05&account_id=${acc}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map((e) => e.title), ['with-acc']);
});

test('GET /?loan_id=: Drilldown listet die verknüpften Zahlungs-Einträge', async () => {
  const loan = db.prepare(`INSERT INTO budget_loans (title, borrower, total_amount, installment_count, start_month, created_by)
                           VALUES ('Auto','Bob',1000,10,'2032-01',?)`).run(A).lastInsertRowid;
  const eid = insertEntry({ title: 'rate-1', amount: 100, category: 'Sonstiges Einkommen', date: '2032-06-01' });
  db.prepare(`INSERT INTO budget_loan_payments (loan_id, installment_number, amount, paid_date, budget_entry_id, created_by)
              VALUES (?,1,100,'2032-06-01',?,?)`).run(loan, eid, A);
  const r = await call('GET', `/?loan_id=${loan}`);
  assert.equal(r.status, 200);
  assert.ok(r.body.data.some((e) => e.id === eid && e.loan_id === loan), 'verknüpfter Eintrag erscheint');
});

// ── POST / ───────────────────────────────────────────────────────────────────────
test('POST /: ungültige Subkategorie → 400', async () => {
  const r = await call('POST', '/', { body: { title: 'x', amount: -5, category: 'food', subcategory: 'does-not-exist', date: '2033-01-10' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /subcategory/i);
});

test('POST /: unbekanntes Konto → 400', async () => {
  const r = await call('POST', '/', { body: { title: 'x', amount: -5, category: 'food', date: '2033-01-11', account_id: 999999 } });
  assert.equal(r.status, 400);
  // Englisch wie jeder Satz des Servers - bis #1668 stand hier "Konto nicht gefunden.".
  assert.equal(r.body.error, 'Account not found.');
});

test('POST /: virtuelles Budget glättet den Jahresbetrag auf den Monatsanteil', async () => {
  const r = await call('POST', '/', {
    body: { title: 'Versicherung', amount: -1200, category: 'financial_other', date: '2033-02-01',
            is_recurring: true, recurrence_virtual: true, recurrence_interval: 'yearly' },
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.amount, -100, 'amount = -1200 / 12 Monate');
  assert.equal(r.body.data.recurrence_full_amount, -1200, 'voller Periodenbetrag bleibt erhalten');
  assert.equal(r.body.data.recurrence_virtual, 1);
});

// ── PUT /:id ───────────────────────────────────────────────────────────────────
test('PUT /:id: unbekannte id → 404', async () => {
  const r = await call('PUT', '/999999', { body: { title: 'x' } });
  assert.equal(r.status, 404);
});

test('PUT /:id: ungültige Subkategorie → 400', async () => {
  const id = insertEntry({ title: 'edit-me', amount: -5, category: 'food', date: '2033-03-10' });
  const r = await call('PUT', `/${id}`, { body: { category: 'food', subcategory: 'bogus' } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /subcategory/i);
});

// #3558: an der laufenden Serie liess eine neue Kategorie oder Unterkategorie
// allein die gespeicherte, nicht mehr passende Gegenseite stehen - PUT /:id
// weist dasselbe Paar ab.
test('#3558: PUT /:id/series: eine neue Kategorie prueft die gespeicherte Unterkategorie neu', async () => {
  const anchor = insertEntry({
    title: 'mismatch', amount: -10, category: 'subscriptions', subcategory: 'subscription_entertainment',
    date: '2033-04-10', is_recurring: 1, recurrence_interval: 'monthly',
  });
  const r = await call('PUT', `/${anchor}/series`, { body: { category: 'food' } });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /subcategory/i);
});

test('#3558: PUT /:id/series: eine neue Unterkategorie allein prueft sie gegen die gespeicherte Kategorie', async () => {
  const anchor = insertEntry({
    title: 'mismatch', amount: -10, category: 'subscriptions', subcategory: 'subscription_entertainment',
    date: '2033-04-10', is_recurring: 1, recurrence_interval: 'monthly',
  });
  const r = await call('PUT', `/${anchor}/series`, { body: { subcategory: 'groceries' } });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.error, /subcategory/i);
});

test('#3558: PUT /:id/series: category: null behaelt die gespeicherte Kategorie, kein 500', async () => {
  const anchor = insertEntry({
    title: 'nullcat', amount: -10, category: 'subscriptions', subcategory: 'subscription_entertainment',
    date: '2033-04-10', is_recurring: 1, recurrence_interval: 'monthly',
  });
  const r = await call('PUT', `/${anchor}/series`, { body: { category: null } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.series.category, 'subscriptions');
  assert.equal(r.body.data.series.subcategory, 'subscription_entertainment');
});

test('#3558: PUT /:id/series: subcategory: null behaelt die gespeicherte, mit fremder Kategorie weist sie ab', async () => {
  const other = db.prepare("SELECT key FROM budget_subcategories WHERE category_key = 'subscriptions' ORDER BY sort_order DESC, key DESC").pluck().get();
  const anchor = insertEntry({
    title: 'nullsub', amount: -10, category: 'subscriptions', subcategory: other,
    date: '2033-04-10', is_recurring: 1, recurrence_interval: 'monthly',
  });
  const kept = await call('PUT', `/${anchor}/series`, { body: { subcategory: null } });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  assert.equal(kept.body.data.series.subcategory, other);
  const refused = await call('PUT', `/${anchor}/series`, { body: { category: 'food', subcategory: null } });
  assert.deepEqual([refused.status, refused.body.reason], [400, 'entry_subcategory_invalid']);
});

test('PUT /:id: Konto setzen und wieder entfernen', async () => {
  const acc = db.prepare("INSERT INTO budget_accounts (name, created_by) VALUES ('Spar', ?)").run(A).lastInsertRowid;
  const id = insertEntry({ title: 'acc-toggle', amount: -5, category: 'food', date: '2033-04-10' });
  const set = await call('PUT', `/${id}`, { body: { account_id: acc } });
  assert.equal(set.status, 200);
  assert.equal(set.body.data.account_id, acc);
  const clear = await call('PUT', `/${id}`, { body: { account_id: null } });
  assert.equal(clear.status, 200);
  assert.equal(clear.body.data.account_id, null, 'null entfernt die Zuordnung');
});

test('PUT /:id: virtuelles Budget rechnet den Halbjahresbetrag neu', async () => {
  const id = insertEntry({ title: 'v-edit', amount: -50, category: 'financial_other', date: '2033-05-10' });
  const r = await call('PUT', `/${id}`, { body: {
    is_recurring: true, recurrence_virtual: true,
    recurrence_interval: 'monthly', recurrence_interval_count: 6, amount: -600,
  } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.amount, -100, 'amount = -600 / 6 Monate');
  assert.equal(r.body.data.recurrence_interval_count, 6);
  assert.equal(r.body.data.recurrence_full_amount, -600);
});

test('PUT /:id: half_year ist kein Intervall mehr → 400', async () => {
  // Nach der Normalisierung auf Einheit + Anzahl (#636) gibt es genau eine
  // Schreibweise fuer den Halbjahres-Rhythmus.
  const id = insertEntry({ title: 'legacy', amount: -50, category: 'food', date: '2033-05-11' });
  const r = await call('PUT', `/${id}`, { body: { is_recurring: true, recurrence_interval: 'half_year' } });
  assert.equal(r.status, 400);
  // Seit #2810 die Absage des Schemas (Werteliste), die das Feld nennt.
  assert.deepEqual(r.body.fields, [{ path: 'body/recurrence_interval', rule: 'enum' }]);
});

test('POST: Intervall-Anzahl ausserhalb von [1, 99] → 400', async () => {
  for (const count of [0, -1, 100, 2.5, 'zwei']) {
    const r = await call('POST', '/', { body: {
      title: 'bad-count', amount: -10, category: 'food', date: '2033-06-01',
      is_recurring: 1, recurrence_interval: 'weekly', recurrence_interval_count: count,
    } });
    assert.equal(r.status, 400, `count=${count} muss abgelehnt werden`);
  }
});

test('POST: woechentliche Serie speichert Einheit und Anzahl', async () => {
  const r = await call('POST', '/', { body: {
    title: 'weekly', amount: -25, category: 'food', date: '2033-06-03',
    is_recurring: 1, recurrence_interval: 'weekly', recurrence_interval_count: 2,
  } });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.recurrence_interval, 'weekly');
  assert.equal(r.body.data.recurrence_interval_count, 2);
});

test('PUT /:id: ungültiger Betrag → 400', async () => {
  const id = insertEntry({ title: 'amt', amount: -5, category: 'food', date: '2033-05-20' });
  const r = await call('PUT', `/${id}`, { body: { amount: 'viel' } });
  assert.equal(r.status, 400);
  // Seit #2810 die Absage des Schemas, die das Feld nennt.
  assert.deepEqual(r.body.fields, [{ path: 'body/amount', rule: 'type' }]);
});

test('PUT /:id: unbekanntes Konto → 400', async () => {
  const id = insertEntry({ title: 'acc-bad', amount: -5, category: 'food', date: '2033-05-21' });
  const r = await call('PUT', `/${id}`, { body: { account_id: 888888 } });
  assert.equal(r.status, 400);
  // Englisch wie jeder Satz des Servers - bis #1668 stand hier "Konto nicht gefunden.".
  assert.equal(r.body.error, 'Account not found.');
});

test('PUT /:id: Sichtbarkeit umschalten (owner_id bleibt fix)', async () => {
  const id = insertEntry({ title: 'vis', amount: -5, category: 'food', date: '2033-05-22', owner_id: A, visibility: 'shared' });
  const r = await call('PUT', `/${id}`, { body: { visibility: 'private' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.visibility, 'private');
  assert.equal(r.body.data.owner_id, A, 'owner_id unverändert');
});

test('PUT /:id: laufende Dokumentlöschung lässt Buchung unverändert', async () => {
  const id = insertEntry({ title: 'vorher', amount: -5, category: 'food', date: '2033-05-23' });
  const documentId = db.prepare(`
    INSERT INTO family_documents
      (name, original_name, mime_type, file_size, content_data, category, visibility, status, created_by)
    VALUES ('Beleg', 'beleg.txt', 'text/plain', 1, ?, 'other', 'family', 'active', ?)
  `).run(Buffer.from('x'), A).lastInsertRowid;

  lockDocumentDeletes([documentId]);
  try {
    const r = await call('PUT', `/${id}`, {
      body: { title: 'nachher', amount: -99, attachment_document_ids: [documentId] },
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.reason, 'DOCUMENT_DELETE_IN_PROGRESS');
    const unchanged = db.prepare('SELECT title, amount FROM budget_entries WHERE id = ?').get(id);
    assert.equal(unchanged.title, 'vorher');
    assert.equal(unchanged.amount, -5);
  } finally {
    unlockDocumentDeletes([documentId]);
  }
});

// ── PUT /:id: Loan-Payment-Kopplung ──────────────────────────────────────────────

/**
 * Legt ein Darlehen samt bezahlter Rate und gekoppeltem Budget-Eintrag an (#638/#859).
 * Das Vorzeichen des Eintrags folgt der Richtung - genau so, wie der Loans-Router
 * bucht; die Rate selbst bleibt positiv (CHECK amount > 0).
 * @param {{ direction?: string, amount?: number, date?: string, total?: number, currency?: string | null, rate?: number | null }} [options]
 */
function loanWithPayment({ direction = 'lent', amount = 100, date, total = 1000, currency = null, rate = null } = {}) {
  const loan = db.prepare(`INSERT INTO budget_loans (title, borrower, total_amount, installment_count, start_month, created_by, direction, currency, exchange_rate)
                           VALUES ('L','Bo',?,10,'2033-01',?,?,?,?)`)
    .run(total, A, direction, currency, rate ?? 1).lastInsertRowid;
  const borrowed = direction === 'borrowed';
  const eid = insertEntry({
    title: 'pay',
    amount: (borrowed ? -1 : 1) * amount,
    category: borrowed ? 'financial_other' : 'Sonstiges Einkommen',
    subcategory: borrowed ? 'loans_interest' : '',
    date,
  });
  const pid = db.prepare(`INSERT INTO budget_loan_payments (loan_id, installment_number, amount, paid_date, budget_entry_id, created_by)
              VALUES (?,1,?,?,?,?)`).run(loan, amount, date, eid, A).lastInsertRowid;
  return { loan, eid, pid };
}

test('PUT /:id: ein unveraenderter Betrag laesst die Rate stehen, wenn das Konto inzwischen die Darlehenswaehrung traegt (#4045)', async () => {
  // 100 EUR Rate, gebucht als 110 auf einem Dollar-Konto (Kurs 1,1). Das Konto
  // wird danach auf EUR umgestellt. Nur der Titel aendert sich: die Rate bleibt 100.
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('currency', 'EUR')").run();
  const account = db.prepare("INSERT INTO budget_accounts (name, currency, created_by) VALUES ('USD', 'EUR', ?)").run(A).lastInsertRowid;
  const { eid, pid } = loanWithPayment({ direction: 'borrowed', amount: 100, date: '2033-05-20', currency: 'EUR', rate: 1.1 });
  db.prepare('UPDATE budget_entries SET amount = -110, account_id = ? WHERE id = ?').run(account, eid);

  const r = await call('PUT', `/${eid}`, { body: { amount: -110, title: 'Rate, nur der Titel' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.amount, -110, 'der gebuchte Betrag bleibt');
  assert.equal(db.prepare('SELECT amount FROM budget_loan_payments WHERE id = ?').get(pid).amount, 100,
    'die Rate bleibt 100, obwohl das Konto heute EUR ist');
});

test('PUT /:id: ein unveraenderter Betrag laesst die Rate stehen, wenn das Konto inzwischen die Haushaltswaehrung traegt (#4045)', async () => {
  // 100 USD Rate, gebucht als 100 auf einem Dollar-Konto. Das Konto wird danach
  // auf EUR umgestellt, der feste Kurs des Darlehens ist 0,9.
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('currency', 'EUR')").run();
  const account = db.prepare("INSERT INTO budget_accounts (name, currency, created_by) VALUES ('USD', 'EUR', ?)").run(A).lastInsertRowid;
  const { eid, pid } = loanWithPayment({ direction: 'borrowed', amount: 100, date: '2033-05-21', currency: 'USD', rate: 0.9 });
  db.prepare('UPDATE budget_entries SET account_id = ? WHERE id = ?').run(account, eid);

  const r = await call('PUT', `/${eid}`, { body: { amount: -100, title: 'Rate, nur der Titel' } });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT amount FROM budget_loan_payments WHERE id = ?').get(pid).amount, 100);
});

test('PUT /:id: ein unveraenderter Betrag rundet die Rate nicht neu (#4045)', async () => {
  // 33,33 USD zu 0,5 stehen als 16,67 EUR in der Buchung; zurueckgerechnet waeren es 33,34.
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('currency', 'EUR')").run();
  const { eid, pid } = loanWithPayment({ direction: 'borrowed', amount: 33.33, date: '2033-05-22', currency: 'USD', rate: 0.5 });
  db.prepare('UPDATE budget_entries SET amount = -16.67 WHERE id = ?').run(eid);

  const r = await call('PUT', `/${eid}`, { body: { amount: -16.67, title: 'Rate, nur der Titel' } });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT amount FROM budget_loan_payments WHERE id = ?').get(pid).amount, 33.33);
});

test('PUT /:id: ein geaenderter Betrag folgt der heutigen Kontowaehrung, nicht dem gebuchten Kurs (#4045)', async () => {
  // 100 EUR Rate, gebucht als 110 auf einem Dollar-Konto, das heute EUR traegt.
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('currency', 'EUR')").run();
  const account = db.prepare("INSERT INTO budget_accounts (name, currency, created_by) VALUES ('USD', 'EUR', ?)").run(A).lastInsertRowid;
  const { eid, pid } = loanWithPayment({ direction: 'borrowed', amount: 100, date: '2033-05-23', currency: 'EUR' });
  db.prepare('UPDATE budget_entries SET amount = -110, account_id = ? WHERE id = ?').run(account, eid);

  const r = await call('PUT', `/${eid}`, { body: { amount: -120 } });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT amount FROM budget_loan_payments WHERE id = ?').get(pid).amount, 120);
});

test('PUT /:id: bei einer verteilten Serie zaehlt der volle Betrag, nicht der Monatsanteil (#4045)', async () => {
  // Rate 1200, jaehrlich verteilt: die Buchung traegt 100 im Monat und 1200 voll.
  const spread = (/** @type {string} */ date) => {
    const made = loanWithPayment({ direction: 'borrowed', amount: 1200, total: 5000, date });
    db.prepare(`UPDATE budget_entries SET amount = -100, recurrence_full_amount = -1200, is_recurring = 1,
                recurrence_interval = 'yearly', recurrence_virtual = 1 WHERE id = ?`).run(made.eid);
    return made;
  };
  const paid = (/** @type {any} */ pid) => db.prepare('SELECT amount FROM budget_loan_payments WHERE id = ?').get(pid).amount;

  const same = spread('2033-05-24');
  assert.equal((await call('PUT', `/${same.eid}`, { body: { amount: -1200, title: 'nur der Titel' } })).status, 200);
  assert.equal(paid(same.pid), 1200, 'der volle Betrag blieb gleich');

  const changed = spread('2033-05-25');
  assert.equal((await call('PUT', `/${changed.eid}`, { body: { amount: -100, recurrence_virtual: false } })).status, 200);
  assert.equal(paid(changed.pid), 100, 'aus 1200 wurden 100, auch wenn das der Monatsanteil war');
});

test('PUT /:id: nach dem Ende der Verteilung zaehlt der Betrag der Buchung, nicht der alte volle (#4045)', async () => {
  // 1200 EUR Rate, gebucht als 1320 auf einem Dollar-Konto. Erst verteilt, dann ueber
  // "alle kuenftigen" nicht mehr: die vergangene Buchung behaelt den Monatsanteil 110.
  db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('currency', 'EUR')").run();
  const account = db.prepare("INSERT INTO budget_accounts (name, currency, created_by) VALUES ('USD', 'USD', ?)").run(A).lastInsertRowid;
  const { eid, pid } = loanWithPayment({ direction: 'borrowed', amount: 1200, total: 5000, date: '2020-05-20', currency: 'EUR' });
  db.prepare('UPDATE budget_entries SET amount = -1320, account_id = ? WHERE id = ?').run(account, eid);
  const paid = () => db.prepare('SELECT amount FROM budget_loan_payments WHERE id = ?').get(pid).amount;
  const row = () => db.prepare('SELECT amount, recurrence_virtual AS spread FROM budget_entries WHERE id = ?').get(eid);
  const yearly = { is_recurring: true, recurrence_interval: 'yearly' };

  assert.equal((await call('PUT', `/${eid}`, { body: { ...yearly, recurrence_virtual: true } })).status, 200);
  assert.deepEqual({ ...row() }, { amount: -110, spread: 1 });
  assert.equal((await call('PUT', `/${eid}`, { body: { amount: -1320, title: 'nur der Titel' } })).status, 200);
  assert.equal(paid(), 1200, 'verteilt: der volle Betrag blieb gleich');
  assert.equal((await call('PUT', `/${eid}`, { body: { amount: -1430 } })).status, 200);
  assert.equal(paid(), 1300, 'verteilt und geaendert: 1430 zum gebuchten Kurs 1,1');
  assert.equal((await call('PUT', `/${eid}`, { body: { amount: -1320 } })).status, 200);

  assert.equal((await call('PUT', `/${eid}/series`, { body: { recurrence_interval: 'yearly', recurrence_virtual: false } })).status, 200);
  assert.deepEqual({ ...row() }, { amount: -110, spread: 0 });
  assert.equal((await call('PUT', `/${eid}`, { body: { amount: -110, title: 'wieder nur der Titel' } })).status, 200);
  assert.equal(paid(), 1200, 'die Rate bleibt stehen');
});

test('PUT /:id: Rate eines aufgenommenen Kredits bleibt korrigierbar (#859)', async () => {
  // Der gemeldete Bug: Seit die Richtung existiert (#638), bucht eine Rate auf einen
  // aufgenommenen Kredit als Ausgabe - also negativ. Die alte Prüfung "muss Einkommen
  // bleiben" wies damit jede Korrektur ab, die das Edit-Modal überhaupt senden kann.
  const { eid, pid } = loanWithPayment({ direction: 'borrowed', date: '2033-06-01' });
  const r = await call('PUT', `/${eid}`, { body: { amount: -50 } });
  assert.equal(r.status, 200, 'Korrektur wird angenommen');
  assert.equal(r.body.data.amount, -50, 'Eintrag bleibt eine Ausgabe');
  assert.equal(db.prepare('SELECT amount FROM budget_loan_payments WHERE id = ?').get(pid).amount, 50,
    'die Rate selbst bleibt vorzeichenlos (CHECK amount > 0)');
});

test('PUT /:id: das Vorzeichen gehört dem Darlehen, nicht dem Request', async () => {
  // Ein Client, der den Typ-Umschalter umgeht, darf die Buchungsrichtung nicht kippen -
  // daran hängen Monatsbilanz, Statistik und Kontosaldo.
  const borrowedCase = loanWithPayment({ direction: 'borrowed', date: '2033-06-02' });
  const up = await call('PUT', `/${borrowedCase.eid}`, { body: { amount: 70 } });
  assert.equal(up.status, 200);
  assert.equal(up.body.data.amount, -70, 'positiv gesendet, als Ausgabe gebucht');

  const lentCase = loanWithPayment({ direction: 'lent', date: '2033-06-03' });
  const down = await call('PUT', `/${lentCase.eid}`, { body: { amount: -70 } });
  assert.equal(down.status, 200);
  assert.equal(down.body.data.amount, 70, 'negativ gesendet, als Einnahme gebucht');
});

test('PUT /:id: Betrag null wird abgewiesen, in beide Richtungen', async () => {
  // Vorher deckte die income-Prüfung das mit ab. Fällt sie weg, muss die Null
  // eigens abgefangen werden - sonst verletzt sie CHECK(amount > 0) als 500er.
  for (const [direction, day] of [['borrowed', '2033-06-04'], ['lent', '2033-06-05']]) {
    const { eid } = loanWithPayment({ direction, date: day });
    const r = await call('PUT', `/${eid}`, { body: { amount: 0 } });
    assert.equal(r.status, 400, `${direction}: 0 abgewiesen`);
    assert.match(r.body.error, /greater than zero/i);
  }
});

test('PUT /:id: die Rest-Grenze greift auch bei einem aufgenommenen Kredit', async () => {
  // Der Restschuld-Vergleich lief gegen den vorzeichenbehafteten Betrag: bei einer
  // Ausgabe war er damit immer erfüllt und die Grenze wirkungslos.
  const { eid } = loanWithPayment({ direction: 'borrowed', date: '2033-06-06' });
  const r = await call('PUT', `/${eid}`, { body: { amount: -5000 } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /remaining loan/i);
});

test('PUT /:id: aufgenommener Kredit in Fremdwährung - Kurs und Vorzeichen greifen zusammen', async () => {
  // 1 USD = 0,50 EUR. 100 EUR Ausgabe entsprechen 200 USD Rate.
  const { eid, pid } = loanWithPayment({ direction: 'borrowed', date: '2033-06-07', currency: 'USD', rate: 0.5 });
  // Gebucht sind 100 USD als 50 EUR; der Betrag aendert sich also wirklich (#4045).
  db.prepare('UPDATE budget_entries SET amount = -50 WHERE id = ?').run(eid);
  const r = await call('PUT', `/${eid}`, { body: { amount: -100 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.amount, -100, 'Eintrag bleibt eine Ausgabe in Budget-Währung');
  assert.equal(db.prepare('SELECT amount FROM budget_loan_payments WHERE id = ?').get(pid).amount, 200,
    '100 EUR / 0,50 = 200 USD, positiv geführt');
});

test('PUT /:id: Rückzahlung über dem Restbetrag → 400', async () => {
  const loan = db.prepare(`INSERT INTO budget_loans (title, borrower, total_amount, installment_count, start_month, created_by)
                           VALUES ('L2','Bo',1000,10,'2033-01',?)`).run(A).lastInsertRowid;
  const eid = insertEntry({ title: 'pay2', amount: 100, category: 'Sonstiges Einkommen', date: '2033-07-01' });
  db.prepare(`INSERT INTO budget_loan_payments (loan_id, installment_number, amount, paid_date, budget_entry_id, created_by)
              VALUES (?,1,100,'2033-07-01',?,?)`).run(loan, eid, A);
  const r = await call('PUT', `/${eid}`, { body: { amount: 5000 } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /remaining loan/i);
});

test('PUT /:id: gültige Rückzahlung aktualisiert Eintrag + Payment synchron', async () => {
  const loan = db.prepare(`INSERT INTO budget_loans (title, borrower, total_amount, installment_count, start_month, created_by)
                           VALUES ('L3','Bo',1000,10,'2033-01',?)`).run(A).lastInsertRowid;
  const eid = insertEntry({ title: 'pay3', amount: 100, category: 'Sonstiges Einkommen', date: '2033-08-01' });
  const pid = db.prepare(`INSERT INTO budget_loan_payments (loan_id, installment_number, amount, paid_date, budget_entry_id, created_by)
              VALUES (?,1,100,'2033-08-01',?,?)`).run(loan, eid, A).lastInsertRowid;
  const r = await call('PUT', `/${eid}`, { body: { amount: 500 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.amount, 500, 'Eintragsbetrag aktualisiert');
  const pay = db.prepare('SELECT amount FROM budget_loan_payments WHERE id = ?').get(pid);
  assert.equal(pay.amount, 500, 'Payment folgt dem Eintragsbetrag');
});

test('PUT /:id: Fremdwährungs-Darlehen (#582) rechnet den Eintragsbetrag zurück', async () => {
  // Darlehen in USD, 1 USD = 0,50 EUR. Der Budget-Eintrag steht in EUR, die
  // gekoppelte Rate in USD - ein Edit des Eintrags darf die Restschuld nicht
  // verdoppeln, sondern muss über den Kurs zurückrechnen.
  const loan = db.prepare(`INSERT INTO budget_loans (title, borrower, total_amount, installment_count, start_month, created_by, currency, exchange_rate)
                           VALUES ('L-USD','Bo',1000,10,'2033-01',?,'USD',0.5)`).run(A).lastInsertRowid;
  const eid = insertEntry({ title: 'pay-usd', amount: 50, category: 'Sonstiges Einkommen', date: '2033-09-01' });
  const pid = db.prepare(`INSERT INTO budget_loan_payments (loan_id, installment_number, amount, paid_date, budget_entry_id, created_by)
              VALUES (?,1,100,'2033-09-01',?,?)`).run(loan, eid, A).lastInsertRowid;

  const r = await call('PUT', `/${eid}`, { body: { amount: 100 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.amount, 100, 'Eintrag bleibt in Budget-Währung');
  const pay = db.prepare('SELECT amount FROM budget_loan_payments WHERE id = ?').get(pid);
  assert.equal(pay.amount, 200, '100 EUR / 0,50 = 200 USD Rate');
});

test('PUT /:id: Rest-Grenze eines Fremdwährungs-Darlehens gilt in Darlehenswährung', async () => {
  // Restschuld 1000 USD. 400 EUR entsprechen bei 0,50 genau 800 USD (erlaubt),
  // 600 EUR wären 1200 USD und müssen abgewiesen werden.
  const loan = db.prepare(`INSERT INTO budget_loans (title, borrower, total_amount, installment_count, start_month, created_by, currency, exchange_rate)
                           VALUES ('L-USD2','Bo',1000,10,'2033-01',?,'USD',0.5)`).run(A).lastInsertRowid;
  const eid = insertEntry({ title: 'pay-usd2', amount: 50, category: 'Sonstiges Einkommen', date: '2033-10-01' });
  db.prepare(`INSERT INTO budget_loan_payments (loan_id, installment_number, amount, paid_date, budget_entry_id, created_by)
              VALUES (?,1,100,'2033-10-01',?,?)`).run(loan, eid, A);

  assert.equal((await call('PUT', `/${eid}`, { body: { amount: 400 } })).status, 200);
  const tooMuch = await call('PUT', `/${eid}`, { body: { amount: 600 } });
  assert.equal(tooMuch.status, 400);
  assert.match(tooMuch.body.error, /remaining loan/i);
});

// ── DELETE /:id ──────────────────────────────────────────────────────────────────
test('DELETE /:id: unbekannte id → 404', async () => {
  const r = await call('DELETE', '/999999');
  assert.equal(r.status, 404);
});

test('DELETE /:id: entfernt verknüpfte Rückzahlung mit (Cascade)', async () => {
  const loan = db.prepare(`INSERT INTO budget_loans (title, borrower, total_amount, installment_count, start_month, created_by)
                           VALUES ('L4','Bo',1000,10,'2034-01',?)`).run(A).lastInsertRowid;
  const eid = insertEntry({ title: 'pay4', amount: 100, category: 'Sonstiges Einkommen', date: '2034-02-01' });
  const pid = db.prepare(`INSERT INTO budget_loan_payments (loan_id, installment_number, amount, paid_date, budget_entry_id, created_by)
              VALUES (?,1,100,'2034-02-01',?,?)`).run(loan, eid, A).lastInsertRowid;
  const r = await call('DELETE', `/${eid}`);
  assert.equal(r.status, 204);
  assert.equal(db.prepare('SELECT 1 FROM budget_entries WHERE id = ?').get(eid), undefined, 'Eintrag weg');
  assert.equal(db.prepare('SELECT 1 FROM budget_loan_payments WHERE id = ?').get(pid), undefined, 'Payment mit-gelöscht');
});

test('DELETE /:id: gelöschte Serien-Instanz markiert ihren Fälligkeitstag als übersprungen', async () => {
  const parent = insertEntry({ title: 'series', amount: -20, category: 'food', date: '2034-03-01', is_recurring: 1 });
  const inst = insertEntry({ title: 'series', amount: -20, category: 'food', date: '2034-05-15', recurrence_parent_id: parent });
  const r = await call('DELETE', `/${inst}`);
  assert.equal(r.status, 204);
  // Am Tag, nicht am Monat (#636): sonst nähme eine gelöschte Woche die übrigen mit.
  const skip = db.prepare('SELECT 1 FROM budget_recurrence_skipped WHERE parent_id = ? AND date = ?').get(parent, '2034-05-15');
  assert.ok(skip, 'Skip-Markierung gesetzt, damit die Instanz nicht neu materialisiert wird');
});

// ── PUT /:id/series ──────────────────────────────────────────────────────────────
test('PUT /:id/series: unbekannte id → 404', async () => {
  const r = await call('PUT', '/999999/series', { body: { title: 'x' } });
  assert.equal(r.status, 404);
});

test('PUT /:id/series: Nicht-Serie → 400', async () => {
  const id = insertEntry({ title: 'plain', amount: -5, category: 'food', date: '2035-01-10', is_recurring: 0 });
  const r = await call('PUT', `/${id}/series`, { body: { amount: -9 } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /recurring/i);
});

test('PUT /:id/series: ungültiger Betrag → 400', async () => {
  const parent = insertEntry({ title: 's-amt', amount: -5, category: 'food', date: '2035-01-20', is_recurring: 1 });
  const r = await call('PUT', `/${parent}/series`, { body: { amount: 'nope' } });
  assert.equal(r.status, 400);
  // Seit #2810 die Absage des Schemas, die das Feld nennt.
  assert.deepEqual(r.body.fields, [{ path: 'body/amount', rule: 'type' }]);
});

test('PUT /:id/series: virtuelles Budget glättet den Serien-Jahresbetrag', async () => {
  const parent = insertEntry({ title: 's-virt', amount: -50, category: 'financial_other', date: '2035-01-25', is_recurring: 1 });
  const r = await call('PUT', `/${parent}/series`, { body: { recurrence_virtual: true, recurrence_interval: 'yearly', amount: -1200 } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.amount, -100, 'geglätteter Monatsanteil -1200/12');
  assert.equal(r.body.data.recurrence_full_amount, -1200);
  assert.equal(r.body.data.recurrence_interval, 'yearly');
});

test('PUT /:id/series: aktualisiert das Original und propagiert Sichtbarkeit auf alle Instanzen', async () => {
  const parent = insertEntry({ title: 'orig', amount: -20, category: 'food', date: '2035-02-01', is_recurring: 1, visibility: 'shared' });
  const past = insertEntry({ title: 'orig', amount: -20, category: 'food', date: '2000-01-15', recurrence_parent_id: parent, visibility: 'shared' });
  const future = insertEntry({ title: 'orig', amount: -20, category: 'food', date: '2099-12-15', recurrence_parent_id: parent, visibility: 'shared' });
  setMode('personal'); // Sichtbarkeit greift nur im personal-Modus, Propagation ist aber datumsunabhängig
  const r = await call('PUT', `/${parent}/series`, { as: { id: A, role: 'member' }, body: { title: 'neu', visibility: 'private' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.title, 'neu', 'Original-Titel aktualisiert');
  // Sichtbarkeit trifft ALLE Instanzen (privat→geteilt-Leak-Schutz), unabhängig vom Datum.
  assert.equal(db.prepare('SELECT visibility FROM budget_entries WHERE id = ?').get(past).visibility, 'private', 'Vergangenheits-Instanz geerbt');
  // Bis v2.64.1 wurde die künftige Instanz hier gelöscht und beim nächsten Lesen
  // neu gebaut. Seit der Rhythmus unverändert bleibt, wird sie AKTUALISIERT: sie
  // behält ihre Identität und ihre Belege und trägt trotzdem den neuen Wert.
  // Der Test misst deshalb den Wert, nicht mehr das Verschwinden.
  const nachher = db.prepare('SELECT title FROM budget_entries WHERE id = ?').get(future);
  assert.ok(nachher, '2099er-Instanz bleibt bestehen, statt gelöscht zu werden');
  assert.equal(nachher.title, 'neu', '2099er-Instanz übernimmt den neuen Titel (>= heute)');
  const vergangen = db.prepare('SELECT title FROM budget_entries WHERE id = ?').get(past);
  assert.ok(vergangen, '2000er-Instanz bleibt (< heute)');
  assert.equal(vergangen.title, 'orig', 'eine gebuchte Vergangenheit wird nicht umgeschrieben');
});

test('PUT /:id/series: ein geänderter Rhythmus baut die künftigen Instanzen neu', async () => {
  // Die Gegenrichtung zum Test darüber, und der Grund, warum das Löschen nicht
  // ganz verschwindet: verschiebt sich der Takt, liegen die Termine anderswo -
  // eine bestehende Zeile am alten Datum wäre dann falsch, nicht veraltet.
  const parent = insertEntry({ title: 'takt', amount: -20, category: 'food', date: '2035-02-02', is_recurring: 1, recurrence_interval: 'monthly' });
  const future = insertEntry({ title: 'takt', amount: -20, category: 'food', date: '2099-11-15', recurrence_parent_id: parent });
  const r = await call('PUT', `/${parent}/series`, { body: { recurrence_interval: 'weekly' } });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT 1 FROM budget_entries WHERE id = ?').get(future), undefined,
    'bei geändertem Takt wird die künftige Instanz verworfen und neu berechnet');
});

// Konto an der Serie (#973). Das Feld fehlte in dieser Route ganz, während der
// Einzel-PUT es konnte - und das war genau die eine Reparatur, die dem Melder
// offenstand: Konto an einer Folgebuchung nachtragen, "alle künftigen ändern"
// wählen. Die Route ignorierte das Feld und löschte die Instanz gleich darauf mit.
test('PUT /:id/series: setzt das Konto der Serie und entfernt es wieder', async () => {
  const acc = db.prepare("INSERT INTO budget_accounts (name, created_by) VALUES ('Serien-Giro', ?)").run(A).lastInsertRowid;
  const parent = insertEntry({ title: 's-acc', amount: -20, category: 'food', date: '2035-04-01', is_recurring: 1 });

  const set = await call('PUT', `/${parent}/series`, { body: { account_id: acc } });
  assert.equal(set.status, 200);
  assert.equal(set.body.data.account_id, acc, 'Konto landet am Serien-Original');
  assert.equal(db.prepare('SELECT account_id FROM budget_entries WHERE id = ?').get(parent).account_id, acc);

  const clear = await call('PUT', `/${parent}/series`, { body: { account_id: null } });
  assert.equal(clear.status, 200);
  assert.equal(clear.body.data.account_id, null, 'null entfernt die Zuordnung');
});

test('PUT /:id/series: ohne account_id im Body bleibt das Konto stehen', async () => {
  // Die Route schreibt jedes andere Feld bedingungslos. Ohne die CASE-WHEN-Form
  // würde ein Titel-Update das Konto auf NULL setzen - der Bug, den der Fix
  // hätte einführen können.
  const acc = db.prepare("INSERT INTO budget_accounts (name, created_by) VALUES ('Bleibt', ?)").run(A).lastInsertRowid;
  const parent = insertEntry({ title: 's-keep', amount: -20, category: 'food', date: '2035-04-05', is_recurring: 1, account_id: acc });
  const r = await call('PUT', `/${parent}/series`, { body: { title: 'nur der Titel' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.title, 'nur der Titel');
  assert.equal(r.body.data.account_id, acc, 'ein Titel-Update darf das Konto nicht abräumen');
});

test('PUT /:id/series: unbekanntes Konto → 400', async () => {
  const parent = insertEntry({ title: 's-badacc', amount: -20, category: 'food', date: '2035-04-10', is_recurring: 1 });
  const r = await call('PUT', `/${parent}/series`, { body: { account_id: 999999 } });
  assert.equal(r.status, 400);
  // Englisch wie jeder Satz des Servers - bis #1668 stand hier "Konto nicht gefunden.".
  assert.equal(r.body.error, 'Account not found.');
  assert.equal(db.prepare('SELECT title FROM budget_entries WHERE id = ?').get(parent).title, 's-badacc',
    'die abgelehnte Anfrage darf nichts anderes geschrieben haben');
});

test('PUT /:id/series: eine schon gebuchte Instanz DIESES Monats bleibt stehen', async () => {
  // Der Schnitt lag am Monatsersten. Bei einer Wochenserie liegen mehrere
  // Instanzen im selben Monat, und die vom Monatsanfang war dann bereits
  // gebucht, wurde aber mitgelöscht und aus dem Original neu erzeugt - mitsamt
  // dem gerade gewählten Konto. Eine erfolgte Abbuchung zog so auf ein anderes
  // Konto um. Der Test rechnet mit der echten Uhr statt mit Extremdaten, weil
  // genau die Lage "im laufenden Monat, aber vor heute" den Fehler trug.
  const heute = new Date();
  if (heute.getDate() < 3) return; // am 1./2. gibt es diese Lage nicht
  const monat = `${heute.getFullYear()}-${String(heute.getMonth() + 1).padStart(2, '0')}`;
  const gestern = new Date(heute); gestern.setDate(heute.getDate() - 1);
  const gesternKey = `${monat}-${String(gestern.getDate()).padStart(2, '0')}`;

  const alt = db.prepare("INSERT INTO budget_accounts (name, created_by) VALUES ('Alt', ?)").run(A).lastInsertRowid;
  const neu = db.prepare("INSERT INTO budget_accounts (name, created_by) VALUES ('Neu', ?)").run(A).lastInsertRowid;
  const parent = insertEntry({ title: 'woche', amount: -20, category: 'food', date: `${monat}-01`, is_recurring: 1, account_id: alt });
  const gebucht = insertEntry({ title: 'woche', amount: -20, category: 'food', date: gesternKey, recurrence_parent_id: parent, account_id: alt });

  const r = await call('PUT', `/${parent}/series`, { body: { account_id: neu } });
  assert.equal(r.status, 200);
  const zeile = db.prepare('SELECT account_id FROM budget_entries WHERE id = ?').get(gebucht);
  assert.ok(zeile, 'die gestrige Buchung darf nicht gelöscht werden');
  assert.equal(zeile.account_id, alt,
    'eine bereits erfolgte Abbuchung darf nicht auf das neue Konto umziehen');
});

test('PUT /:id/series: der Schnitt folgt der Haushaltszone, nicht der Serverzone', async () => {
  // Der Kontosaldo liest seinen Stichtag mit todayKey(db) aus der Haushaltszone
  // (#829). Nimmt diese Route stattdessen die Serverzone, liegt die Grenze rund
  // um Mitternacht auf einem anderen Tag als die Zahlen, die der Haushalt sieht.
  // Kiritimati (UTC+14) und Midway (UTC-11) trennen 25 Stunden - ihr Datum ist
  // fast immer verschieden; genau dann traegt der Test etwas.
  const setZone = (tz) => db.prepare(
    `INSERT INTO sync_config (key, value) VALUES ('household_timezone', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(tz);
  const tagIn = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());

  const frueh = 'Pacific/Kiritimati', spaet = 'Pacific/Midway';
  if (tagIn(frueh) === tagIn(spaet)) return; // seltenes Fenster, in dem der Test nichts misst

  try {
    // Der Tag, der in Kiritimati schon laeuft, in Midway aber noch Zukunft ist.
    const grenztag = tagIn(frueh);
    const monat = grenztag.slice(0, 7);
    const parent = insertEntry({ title: 'tz', amount: -20, category: 'food', date: `${monat}-01`, is_recurring: 1 });
    const anGrenze = insertEntry({ title: 'tz', amount: -20, category: 'food', date: grenztag, recurrence_parent_id: parent });

    // In Midway ist dieser Tag noch nicht angebrochen: er liegt hinter dem
    // Schnitt und muss geloescht werden.
    setZone(spaet);
    const r = await call('PUT', `/${parent}/series`, { body: { title: 'tz-neu' } });
    assert.equal(r.status, 200);
    assert.equal(db.prepare('SELECT title FROM budget_entries WHERE id = ?').get(anGrenze).title, 'tz-neu',
      `${grenztag} ist in ${spaet} noch Zukunft und muss den neuen Wert uebernehmen`);

    // In Kiritimati ist derselbe Tag bereits heute - "heute" faellt selbst noch
    // hinter den Schnitt (>=), der Tag DAVOR aber nicht mehr.
    const gestern = new Date(`${grenztag}T12:00:00Z`);
    gestern.setUTCDate(gestern.getUTCDate() - 1);
    const gesternKey = gestern.toISOString().slice(0, 10);
    if (gesternKey.slice(0, 7) !== monat) return; // Monatswechsel: der Cutoff-Monat waere ein anderer
    const davor = insertEntry({ title: 'tz2', amount: -20, category: 'food', date: gesternKey, recurrence_parent_id: parent });
    setZone(frueh);
    const r2 = await call('PUT', `/${parent}/series`, { body: { title: 'tz-neuer' } });
    assert.equal(r2.status, 200);
    const alt = db.prepare('SELECT title FROM budget_entries WHERE id = ?').get(davor);
    assert.ok(alt, `${gesternKey} muss stehen bleiben`);
    assert.equal(alt.title, 'tz2',
      `${gesternKey} liegt in ${frueh} vor heute und darf nicht umgeschrieben werden`);
  } finally {
    db.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
  }
});

test('PUT /:id/series: das Konto wirkt nicht rückwirkend auf vergangene Instanzen', async () => {
  // Anders als die Sichtbarkeit: ein zu weiter Alt-Wert bei visibility ist ein
  // Leck, ein Konto ist eine Tatsache über eine bereits erfolgte Abbuchung.
  // Künftige Instanzen erben es ohnehin über die Neu-Generierung.
  const acc = db.prepare("INSERT INTO budget_accounts (name, created_by) VALUES ('Neu-Giro', ?)").run(A).lastInsertRowid;
  const parent = insertEntry({ title: 's-past', amount: -20, category: 'food', date: '2035-04-20', is_recurring: 1 });
  const past = insertEntry({ title: 's-past', amount: -20, category: 'food', date: '2000-01-15', recurrence_parent_id: parent });

  const r = await call('PUT', `/${parent}/series`, { body: { account_id: acc } });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT account_id FROM budget_entries WHERE id = ?').get(past).account_id, null,
    'die Buchung von 2000 lief nicht über das heute gewählte Konto');
});

test('PUT /:id/series: fremder Nutzer im personal-Modus → 403 (kein Bypass)', async () => {
  const parent = insertEntry({ title: 'a-series', amount: -20, category: 'food', date: '2035-03-01', is_recurring: 1, owner_id: A, visibility: 'shared' });
  setMode('personal');
  const asMember = await call('PUT', `/${parent}/series`, { as: { id: B, role: 'member' }, body: { title: 'hijack' } });
  const asAdmin = await call('PUT', `/${parent}/series`, { as: { id: ADMIN, role: 'admin' }, body: { title: 'hijack' } });
  assert.equal(asMember.status, 403, 'B darf A-Serie nicht ändern');
  assert.equal(asAdmin.status, 403, 'Admin ist kein Owner → auch 403');
  assert.equal(db.prepare('SELECT title FROM budget_entries WHERE id = ?').get(parent).title, 'a-series', 'unverändert');
});

// ── #1035: das Original ist eine gewoehnliche Buchung, die Serie hat eine eigene Definition ──
//
// Bis v2.70 war die erste Zeile einer Serie zweierlei: Vorlage fuer jedes
// kuenftige Vorkommen UND die erste, von Hand erfasste Buchung. "Alle
// kuenftigen aendern" schrieb deshalb auf eine Buchung, die Jahre zurueckliegen
// konnte. Die Tests hier messen beide Seiten der Trennung: die alte Buchung
// bleibt, wie sie war, und die kuenftigen Vorkommen tragen trotzdem den neuen
// Stand - letzteres ueber die echte Materialisierung (GET eines Monats, der
// sicher noch keine Instanz hat), nicht ueber einen Blick in eine Tabelle.
const accountTotal = (accountId) => db.prepare(
  'SELECT COALESCE(SUM(amount), 0) AS s FROM budget_entries WHERE account_id = ?'
).get(accountId).s;
const entryRow = (id) => db.prepare('SELECT * FROM budget_entries WHERE id = ?').get(id);
const newAccount = (name) => db.prepare(
  'INSERT INTO budget_accounts (name, created_by) VALUES (?, ?)'
).run(name, A).lastInsertRowid;
/** Materialisiert `month` ueber die Route und liefert das Vorkommen der Serie darin. */
async function generatedIn(month, anchorId) {
  const r = await call('GET', `/?month=${month}`);
  assert.equal(r.status, 200);
  return db.prepare(
    'SELECT * FROM budget_entries WHERE recurrence_parent_id = ? AND date BETWEEN ? AND ?'
  ).get(anchorId, `${month}-01`, `${month}-31`);
}

test('#1035: Kontowechsel "alle kuenftigen" verschiebt die Originalbuchung von 2020 nicht', async () => {
  // Der gemessene Fall aus dem Issue: Serie ab 05.01.2020 auf "Alt", eine
  // Instanz 05.02.2020, beide -900. Der Wechsel kommt von der Instanz aus.
  const alt = newAccount('Alt-1035');
  const neu = newAccount('Neu-1035');
  const series = await call('POST', '/', { body: {
    title: 'Miete', amount: -900, category: 'housing', subcategory: 'rent_mortgage',
    date: '2020-01-05', is_recurring: 1, recurrence_interval: 'monthly', account_id: alt,
  } });
  assert.equal(series.status, 201);
  const anchor = series.body.data.id;
  const instance = insertEntry({
    title: 'Miete', amount: -900, category: 'housing', subcategory: 'rent_mortgage',
    date: '2020-02-05', recurrence_parent_id: anchor, account_id: alt,
  });
  assert.equal(accountTotal(alt), -1800);

  const r = await call('PUT', `/${instance}/series`, { body: { account_id: neu } });
  assert.equal(r.status, 200);

  assert.equal(entryRow(anchor).account_id, alt,
    'die Buchung vom 05.01.2020 bleibt auf dem Konto, von dem sie abging');
  assert.equal(entryRow(instance).account_id, alt, 'die Instanz vom 05.02.2020 ebenso');
  assert.equal(accountTotal(alt), -1800, 'Saldo Alt unveraendert');
  assert.equal(accountTotal(neu), 0, 'Saldo Neu unveraendert');

  const next = await generatedIn('2099-12', anchor);
  assert.ok(next, 'die Serie laeuft weiter');
  assert.equal(next.account_id, neu, 'kuenftige Vorkommen laufen ueber das neue Konto');
});

test('#1035: Titel, Betrag, Kategorie und Unterkategorie gelten ab heute, nicht fuer die erste Buchung', async () => {
  // "It is not only the account": dieselbe Zeile traegt vier weitere Werte,
  // und die Route hat sie schon immer mit umgeschrieben.
  const series = await call('POST', '/', { body: {
    title: 'Strom', amount: -80, category: 'housing', subcategory: 'utilities',
    date: '2020-01-05', is_recurring: 1, recurrence_interval: 'monthly',
  } });
  const anchor = series.body.data.id;
  const past = insertEntry({
    title: 'Strom', amount: -80, category: 'housing', subcategory: 'utilities',
    date: '2020-02-05', recurrence_parent_id: anchor,
  });
  const future = insertEntry({
    title: 'Strom', amount: -80, category: 'housing', subcategory: 'utilities',
    date: '2099-10-05', recurrence_parent_id: anchor,
  });

  const r = await call('PUT', `/${past}/series`, { body: {
    title: 'Strom neu', amount: -95, category: 'transport', subcategory: 'fuel',
  } });
  assert.equal(r.status, 200);

  const first = entryRow(anchor);
  assert.deepEqual(
    [first.title, first.amount, first.category, first.subcategory],
    ['Strom', -80, 'housing', 'utilities'],
    'die Originalbuchung von 2020 behaelt alle vier Werte',
  );
  const before = entryRow(past);
  assert.deepEqual([before.title, before.amount, before.category, before.subcategory],
    ['Strom', -80, 'housing', 'utilities'], 'die gebuchte Instanz von 2020 ebenso');
  const later = entryRow(future);
  assert.deepEqual([later.title, later.amount, later.category, later.subcategory],
    ['Strom neu', -95, 'transport', 'fuel'], 'die vorhandene kuenftige Instanz zieht nach');
  const fresh = await generatedIn('2099-11', anchor);
  assert.deepEqual([fresh.title, fresh.amount, fresh.category, fresh.subcategory],
    ['Strom neu', -95, 'transport', 'fuel'], 'ein neu entstehendes Vorkommen traegt den neuen Stand');
});

test('#1035: eine Einzel-Korrektur der ersten Buchung ist keine Aenderung der Serie', async () => {
  // Die Gegenrichtung: solange das Original die Vorlage war, schrieb eine
  // Korrektur NUR dieser Buchung (Nachzahlung im ersten Monat) in jedes
  // kuenftige Vorkommen weiter.
  const series = await call('POST', '/', { body: {
    title: 'Wasser', amount: -30, category: 'housing', subcategory: 'utilities',
    date: '2020-01-05', is_recurring: 1, recurrence_interval: 'monthly',
  } });
  const anchor = series.body.data.id;
  const fix = await call('PUT', `/${anchor}`, { body: { title: 'Wasser mit Nachzahlung', amount: -130 } });
  assert.equal(fix.status, 200);
  assert.equal(entryRow(anchor).title, 'Wasser mit Nachzahlung', 'die Buchung selbst ist korrigiert');

  const fresh = await generatedIn('2099-09', anchor);
  assert.equal(fresh.title, 'Wasser', 'die Serie behaelt ihren Titel');
  assert.equal(fresh.amount, -30, 'und ihren Betrag');
});

test('#1035: liegt die erste Buchung selbst noch vor uns, zieht sie mit', async () => {
  // Der Schnitt ist fuer alle Buchungen derselbe - auch fuer die erste. Eine
  // Serie, die naechsten Monat beginnt, hat noch nichts gebucht.
  const series = await call('POST', '/', { body: {
    title: 'Kita', amount: -300, category: 'housing', subcategory: 'utilities',
    date: '2099-01-07', is_recurring: 1, recurrence_interval: 'monthly',
  } });
  const anchor = series.body.data.id;
  const r = await call('PUT', `/${anchor}/series`, { body: { title: 'Kita neu', amount: -320 } });
  assert.equal(r.status, 200);
  assert.equal(entryRow(anchor).title, 'Kita neu');
  assert.equal(entryRow(anchor).amount, -320);
});

test('#1035: Sichtbarkeit gilt fuer die ganze Serie, die erste Buchung eingeschlossen (gewollt)', async () => {
  // Bewusst RUECKWIRKEND, anders als die Werte: wer eine Serie privat stellt,
  // meint auch ihre alten Buchungen - eine private Serie, deren Vergangenheit
  // im Haushalt sichtbar bliebe, waere die Ueberraschung (Entscheidung in #1035).
  const series = await call('POST', '/', { body: {
    title: 'Therapie', amount: -60, category: 'housing', subcategory: 'utilities',
    date: '2020-01-05', is_recurring: 1, recurrence_interval: 'monthly', visibility: 'shared',
  } });
  const anchor = series.body.data.id;
  const past = insertEntry({ title: 'Therapie', amount: -60, date: '2020-02-05', recurrence_parent_id: anchor });
  setMode('personal');
  const r = await call('PUT', `/${past}/series`, { body: { visibility: 'private' } });
  assert.equal(r.status, 200);
  assert.equal(entryRow(anchor).visibility, 'private', 'die erste Buchung von 2020');
  assert.equal(entryRow(past).visibility, 'private', 'die gebuchte Instanz von 2020');
  const fresh = await generatedIn('2099-08', anchor);
  assert.equal(fresh.visibility, 'private', 'und jedes kuenftige Vorkommen');
});

test('#1035: eine beendete Serie erzeugt nichts mehr, eine neu begonnene startet mit den Werten der Buchung', async () => {
  const series = await call('POST', '/', { body: {
    title: 'Zeitung', amount: -20, category: 'housing', subcategory: 'utilities',
    date: '2020-01-05', is_recurring: 1, recurrence_interval: 'monthly',
  } });
  const anchor = series.body.data.id;
  assert.equal((await call('PUT', `/${anchor}`, { body: { is_recurring: false } })).status, 200);
  assert.equal(await generatedIn('2099-07', anchor), undefined, 'beendet heisst beendet');

  assert.equal((await call('PUT', `/${anchor}`, { body: { is_recurring: true, title: 'Zeitung digital' } })).status, 200);
  const fresh = await generatedIn('2099-06', anchor);
  assert.ok(fresh, 'wieder begonnen');
  assert.equal(fresh.title, 'Zeitung digital');
});

test('#1035: eine Einzelbuchung, die per Bearbeiten zur Serie wird, ist deren Vorlage', async () => {
  const plain = insertEntry({ title: 'Einzeln', amount: -12, category: 'housing', subcategory: 'utilities', date: '2020-03-09' });
  const r = await call('PUT', `/${plain}`, { body: { is_recurring: true, title: 'Jetzt monatlich' } });
  assert.equal(r.status, 200);
  const fresh = await generatedIn('2099-05', plain);
  assert.ok(fresh, 'die neue Serie erzeugt Vorkommen');
  assert.equal(fresh.title, 'Jetzt monatlich');
  assert.equal(fresh.amount, -12);
});

// ── #1546: "Alle zukuenftigen" aus einem Vorkommen beendet die Serie nicht ──────
//
// Der Bearbeiten-Dialog eines Vorkommens schickte die Rhythmus-Felder DIESES
// Vorkommens mit: is_recurring 0 und die Spalten-Defaults. Gemessen im echten
// Browser gegen den echten Router (test:budget-series-edit-browser): die Serie
// war danach beendet, jedes Vorkommen ab heute geloescht. Die Tests hier
// schicken genau diesen Body.
const addMonths1546 = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
/** Serie ueber die Route anlegen und die Monate um heute materialisieren. */
async function runningSeries1546(fields) {
  const created = await call('POST', '/', { body: {
    title: 'Miete', amount: -900, category: 'housing', subcategory: 'rent_mortgage', is_recurring: 1, ...fields,
  } });
  assert.equal(created.status, 201);
  const anchor = created.body.data.id;
  const now = todayKeyOf1546().slice(0, 7);
  for (let i = -2; i <= 3; i++) await call('GET', `/?month=${addMonths1546(now, i)}`);
  return anchor;
}
// Derselbe Tag, an dem die Route schneidet: Haushaltszone, nicht UTC.
const { todayKey: todayKey1546 } = await import('../server/utils/timezone.js');
const todayKeyOf1546 = () => todayKey1546(db);
const occurrences1546 = (anchor) => db.prepare(
  'SELECT * FROM budget_entries WHERE recurrence_parent_id = ? ORDER BY date'
).all(anchor);

test('#1546: der alte Dialog-Body eines Vorkommens beendet die Serie nicht mehr', async () => {
  const start = `${addMonths1546(todayKeyOf1546().slice(0, 7), -3)}-05`;
  const anchor = await runningSeries1546({ date: start, recurrence_interval: 'weekly', recurrence_interval_count: 2 });
  const before = occurrences1546(anchor);
  const occurrence = before.find((r) => r.date < todayKeyOf1546());
  const future = before.filter((r) => r.date > todayKeyOf1546()).map((r) => r.id);
  assert.ok(occurrence && future.length, 'Vorkommen vor und nach heute vorhanden');

  // Genau das schickte der Dialog (gemessen): Werte des Vorkommens, Rhythmus
  // aus dessen Spalten-Defaults.
  const r = await call('PUT', `/${occurrence.id}/series`, { body: {
    title: 'Miete neu', amount: -900, category: 'housing', subcategory: 'rent_mortgage', date: occurrence.date,
    is_recurring: 0, recurrence_interval: 'monthly', recurrence_interval_count: 1,
    recurrence_virtual: 0, recurrence_confirm: 0,
  } });
  assert.equal(r.status, 400, 'laut abgewiesen statt still ausgefuehrt');
  assert.match(r.body.error, /cannot end the series/);

  const a = entryRow1546(anchor);
  assert.equal(a.is_recurring, 1, 'die Serie laeuft weiter');
  assert.equal(a.recurrence_interval, 'weekly', 'ihr Rhythmus bleibt');
  assert.equal(a.recurrence_interval_count, 2);
  for (const id of future) assert.ok(entryRow1546(id), `kuenftiges Vorkommen ${id} bleibt stehen`);
  assert.equal(entryRow1546(occurrence.id).title, 'Miete', 'eine abgewiesene Anfrage schreibt nichts');
});

test('#1546: ohne Rhythmus-Felder aendert "alle kuenftigen" die Werte und laesst den Rhythmus stehen', async () => {
  const start = `${addMonths1546(todayKeyOf1546().slice(0, 7), -3)}-05`;
  const anchor = await runningSeries1546({ date: start, recurrence_interval: 'weekly', recurrence_interval_count: 2 });
  const occurrence = occurrences1546(anchor).find((r) => r.date < todayKeyOf1546());
  const futureBefore = occurrences1546(anchor).filter((r) => r.date >= todayKeyOf1546()).map((r) => r.id);

  const r = await call('PUT', `/${occurrence.id}/series`, { body: { title: 'Miete neu' } });
  assert.equal(r.status, 200);
  const a = entryRow1546(anchor);
  assert.equal(a.is_recurring, 1);
  assert.equal(a.recurrence_interval, 'weekly');
  const futureAfter = occurrences1546(anchor).filter((row) => row.date >= todayKeyOf1546());
  assert.deepEqual(futureAfter.map((row) => row.id), futureBefore, 'dieselben Zeilen, nicht neu gebaut');
  assert.ok(futureAfter.every((row) => row.title === 'Miete neu'), 'mit dem neuen Titel');
});

test('#1546: is_recurring true bleibt erlaubt', async () => {
  const anchor = await runningSeries1546({ date: `${addMonths1546(todayKeyOf1546().slice(0, 7), -1)}-07` });
  const r = await call('PUT', `/${anchor}/series`, { body: { is_recurring: true, title: 'Miete' } });
  assert.equal(r.status, 200);
  assert.equal(entryRow1546(anchor).is_recurring, 1);
});

test('#1546: eine virtuelle Serie behaelt ihr virtual-Flag und ihren Periodenbetrag', async () => {
  const start = `${addMonths1546(todayKeyOf1546().slice(0, 7), -3)}-09`;
  const anchor = await runningSeries1546({
    date: start, amount: -1200, recurrence_interval: 'yearly', recurrence_virtual: 1,
  });
  const occurrence = occurrences1546(anchor).find((r) => r.date < todayKeyOf1546());
  assert.equal(occurrence.amount, -100, 'ein Vorkommen traegt den Monatsanteil');

  const r = await call('PUT', `/${occurrence.id}/series`, { body: { title: 'Police neu' } });
  assert.equal(r.status, 200);
  const a = entryRow1546(anchor);
  assert.equal(a.recurrence_virtual, 1, 'virtuell bleibt virtuell');
  assert.equal(a.recurrence_interval, 'yearly');
  assert.equal(a.recurrence_full_amount, -1200, 'Periodenbetrag unveraendert');
});

test('#1546: ein ueber ein Vorkommen geaenderter Betrag einer virtuellen Serie ist dessen Monatsanteil', async () => {
  // Das Vorkommen zeigt 100 im Monat. Wer dort 110 eintraegt, meint 110 im
  // Monat - als Periodenbetrag gelesen, waeren daraus 9,17 geworden.
  const start = `${addMonths1546(todayKeyOf1546().slice(0, 7), -3)}-10`;
  const anchor = await runningSeries1546({
    date: start, amount: -1200, recurrence_interval: 'yearly', recurrence_virtual: 1,
  });
  const occurrence = occurrences1546(anchor).find((r) => r.date < todayKeyOf1546());
  const r = await call('PUT', `/${occurrence.id}/series`, { body: { amount: -110 } });
  assert.equal(r.status, 200);
  const later = occurrences1546(anchor).filter((row) => row.date >= todayKeyOf1546());
  assert.ok(later.length && later.every((row) => row.amount === -110), 'kuenftige Vorkommen tragen 110 im Monat');
  // Der Periodenbetrag gehoert der Definition (#1035); die erste Buchung liegt
  // drei Monate zurueck, ist gebucht und behaelt ihren.
  const def = db.prepare('SELECT * FROM budget_series WHERE anchor_id = ?').get(anchor);
  assert.equal(def.full_amount, -1320, 'Periodenbetrag 12 x 110');
  assert.equal(def.amount, -110, 'Vorlage fuer kuenftige Monate: der Anteil');
  assert.equal(entryRow1546(anchor).recurrence_full_amount, -1200, 'die gebuchte erste Buchung bleibt');
  assert.ok(def.updated_at >= def.created_at && /T.*Z$/.test(def.updated_at),
    'die Serien-Aenderung fuehrt updated_at der Definition nach');
  assert.equal(entryRow1546(anchor).recurrence_virtual, 1);
});

test('#1546: eine so beendete Serie laesst sich an ihrer ersten Buchung wieder starten', async () => {
  // Der Weg fuer Bestaende, die der Fehler schon beendet hat: erste Buchung
  // oeffnen, "wiederkehrend" wieder einschalten, Rhythmus wieder waehlen. Die
  // geloeschten Vorkommen kommen beim naechsten Oeffnen ihres Monats zurueck -
  // sie waren erzeugt, nicht als uebersprungen vermerkt. Belege und einmalige
  // Aenderungen daran kommen nicht zurueck.
  const now = todayKeyOf1546().slice(0, 7);
  const anchor = await runningSeries1546({ date: `${addMonths1546(now, -3)}-11` });
  // Der Schaden, wie ihn die alte Route hinterliess:
  db.prepare('UPDATE budget_entries SET is_recurring = 0 WHERE id = ?').run(anchor);
  db.prepare('DELETE FROM budget_entries WHERE recurrence_parent_id = ? AND date >= ?').run(anchor, todayKeyOf1546());
  const next = addMonths1546(now, 1);
  await call('GET', `/?month=${next}`);
  assert.equal(occurrences1546(anchor).filter((r) => r.date.startsWith(next)).length, 0, 'beendet: nichts');

  const r = await call('PUT', `/${anchor}`, { body: { is_recurring: true, recurrence_interval: 'monthly' } });
  assert.equal(r.status, 200);
  await call('GET', `/?month=${next}`);
  assert.equal(occurrences1546(anchor).filter((row) => row.date.startsWith(next)).length, 1,
    'das Vorkommen des naechsten Monats ist wieder da');
});
const entryRow1546 = (id) => db.prepare('SELECT * FROM budget_entries WHERE id = ?').get(id);

// ── DELETE /:id/series ───────────────────────────────────────────────────────────
test('DELETE /:id/series: unbekannte id → 404', async () => {
  const r = await call('DELETE', '/999999/series');
  assert.equal(r.status, 404);
});

test('DELETE /:id/series: Nicht-Serie → 400', async () => {
  const id = insertEntry({ title: 'plain2', amount: -5, category: 'food', date: '2036-01-10', is_recurring: 0 });
  const r = await call('DELETE', `/${id}/series`);
  assert.equal(r.status, 400);
});

test('DELETE /:id/series: löscht Original und alle Instanzen', async () => {
  const parent = insertEntry({ title: 'kill', amount: -20, category: 'food', date: '2036-02-01', is_recurring: 1 });
  const i1 = insertEntry({ title: 'kill', amount: -20, category: 'food', date: '2036-03-15', recurrence_parent_id: parent });
  const i2 = insertEntry({ title: 'kill', amount: -20, category: 'food', date: '2036-04-15', recurrence_parent_id: parent });
  const r = await call('DELETE', `/${parent}/series`);
  assert.equal(r.status, 204);
  for (const id of [parent, i1, i2]) {
    assert.equal(db.prepare('SELECT 1 FROM budget_entries WHERE id = ?').get(id), undefined, `Eintrag ${id} weg`);
  }
});

test('DELETE /:id/series: fremder Nutzer im personal-Modus → 403 (kein Bypass)', async () => {
  const parent = insertEntry({ title: 'a-keep', amount: -20, category: 'food', date: '2036-05-01', is_recurring: 1, owner_id: A, visibility: 'shared' });
  setMode('personal');
  const asAdmin = await call('DELETE', `/${parent}/series`, { as: { id: ADMIN, role: 'admin' } });
  assert.equal(asAdmin.status, 403);
  assert.ok(db.prepare('SELECT 1 FROM budget_entries WHERE id = ?').get(parent), 'Serie unangetastet');
});


// ── Bestätigung vor der Buchung (#637) ───────────────────────────────────────

test('GET /summary: erwartete Buchungen zählen nicht mit, werden aber ausgewiesen', async () => {
  insertEntry({ title: 'gebucht', amount: -40, category: 'food', date: '2038-02-05' });
  insertEntry({ title: 'erwartet', amount: -60, category: 'food', date: '2038-02-06', is_pending: 1 });
  const r = await call('GET', '/summary?month=2038-02');
  assert.equal(r.status, 200);
  assert.equal(r.body.data.expenses, -40, 'nur die tatsächliche Buchung');
  assert.equal(r.body.data.balance, -40);
  assert.equal(r.body.data.pending.count, 1);
  assert.equal(r.body.data.pending.expenses, -60);
  // Auch die Kategorie-Aufschlüsselung darf die erwartete Buchung nicht führen.
  const food = r.body.data.byCategory.find((c) => c.category === 'food');
  assert.equal(food.total, -40);
});

/** Ein Konto in `currency`; waehlbar sind die dreistelligen Waehrungen heute nicht. */
function currencyAccount(/** @type {string} */ currency) {
  return Number(db.prepare("INSERT INTO budget_accounts (name, type, currency, created_by) VALUES (?, 'checking', ?, ?)")
    .run(`Konto ${currency}`, currency, A).lastInsertRowid);
}

test('#4006: PUT /:id laesst den Betrag in Ruhe und speichert einen gesendeten in den Stellen des Kontos', async () => {
  const [kwd, eur] = [currencyAccount('KWD'), currencyAccount('EUR')];
  const id = insertEntry({ title: 'a', amount: 1.234, date: '2038-05-01', account_id: kwd });
  const amountAfter = async (/** @type {object} */ body) => {
    const r = await call('PUT', `/${id}`, { body });
    assert.equal(r.status, 200);
    return r.body.data.amount;
  };
  assert.equal(await amountAfter({ title: 'b' }), 1.234);
  assert.equal(await amountAfter({ amount: -2.3456 }), -2.346);
  // Das Konto derselben Anfrage zaehlt, nicht das bisherige.
  assert.equal(await amountAfter({ amount: 1.234, account_id: eur }), 1.23);
  assert.equal(await amountAfter({ amount: 1.234, account_id: kwd }), 1.234);
  assert.equal(await amountAfter({ amount: 1.234, account_id: null }), 1.23);
});

test('#4006: another account alone still rounds to its decimals', async () => {
  const id = insertEntry({ title: 'a', amount: 1.234, date: '2038-05-03', account_id: currencyAccount('KWD') });
  const r = await call('PUT', `/${id}`, { body: { account_id: currencyAccount('EUR') } });
  assert.equal(r.body.data.amount, 1.23);
});

test('#4006: a series on a three-decimal account, restarted with its own amount, leaves changed occurrences alone', async () => {
  const kwd = currencyAccount('KWD');
  const anchor = insertSeries('three decimals', '2090-01-01', ['2090-02-01', '2090-03-01']);
  db.prepare('UPDATE budget_entries SET amount = 1.234, account_id = ? WHERE id = ? OR recurrence_parent_id = ?').run(kwd, anchor, anchor);
  assert.equal((await call('PUT', `/${anchor}`, { body: { is_recurring: false } })).status, 200);
  db.prepare('UPDATE budget_entries SET amount = 2.5 WHERE recurrence_parent_id = ?').run(anchor);
  assert.equal((await call('PUT', `/${anchor}`, { body: { is_recurring: true, amount: 1.234 } })).status, 200);
  assert.deepEqual(db.prepare('SELECT DISTINCT amount FROM budget_entries WHERE recurrence_parent_id = ?').pluck().all(anchor), [2.5]);
});

test('#4006: a series on a three-decimal account, restarted with its own amount through /series as well', async () => {
  const kwd = currencyAccount('KWD');
  const anchor = insertSeries('three decimals', '2090-01-01', ['2090-02-01', '2090-03-01']);
  db.prepare('UPDATE budget_entries SET amount = 1.234, account_id = ? WHERE id = ? OR recurrence_parent_id = ?').run(kwd, anchor, anchor);
  assert.equal((await call('PUT', `/${anchor}`, { body: { is_recurring: false } })).status, 200);
  db.prepare('UPDATE budget_entries SET amount = 2.5 WHERE recurrence_parent_id = ?').run(anchor);
  const [occurrence] = db.prepare('SELECT id FROM budget_entries WHERE recurrence_parent_id = ?').pluck().all(anchor);
  const r = await call('PUT', `/${occurrence}/series`, { body: { is_recurring: true, amount: 1.234 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(db.prepare('SELECT DISTINCT amount FROM budget_entries WHERE recurrence_parent_id = ?').pluck().all(anchor), [2.5]);
  assert.equal(db.prepare('SELECT amount FROM budget_series WHERE anchor_id = ?').pluck().get(anchor), 1.234);
});

test('#4006: PATCH /:id/confirm speichert den korrigierten Betrag in den Stellen des Kontos', async () => {
  for (const [currency, expected] of [['KWD', -1.235], ['EUR', -1.23]]) {
    const id = insertEntry({ amount: -5, date: '2038-05-02', is_pending: 1, account_id: currencyAccount(String(currency)) });
    const r = await call('PATCH', `/${id}/confirm`, { body: { amount: 1.2346 } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.amount, expected, String(currency));
  }
});

test('PATCH /:id/confirm: bucht und übernimmt den korrigierten Betrag', async () => {
  const id = insertEntry({ title: 'strom', amount: -60, category: 'housing', date: '2038-03-01', is_pending: 1 });
  const r = await call('PATCH', `/${id}/confirm`, { body: { amount: 58.4, date: '2038-03-03' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.is_pending, 0);
  assert.equal(r.body.data.amount, -58.4, 'Vorzeichen bleibt eine Ausgabe');
  assert.equal(r.body.data.date, '2038-03-03');

  const summary = await call('GET', '/summary?month=2038-03');
  assert.equal(summary.body.data.expenses, -58.4, 'jetzt zählt sie mit');
  assert.equal(summary.body.data.pending.count, 0);
});

test('PATCH /:id/confirm: ohne Angaben bleibt alles, nur der Status wechselt', async () => {
  const id = insertEntry({ title: 'abo', amount: -9.99, category: 'subscriptions', date: '2038-04-01', is_pending: 1 });
  const r = await call('PATCH', `/${id}/confirm`, { body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.is_pending, 0);
  assert.equal(r.body.data.amount, -9.99);
  assert.equal(r.body.data.date, '2038-04-01');
});

test('PATCH /:id/confirm: eine Einnahme bleibt eine Einnahme', async () => {
  const id = insertEntry({ title: 'gehalt', amount: 2000, category: 'food', date: '2038-05-01', is_pending: 1 });
  const r = await call('PATCH', `/${id}/confirm`, { body: { amount: 2010 } });
  assert.equal(r.body.data.amount, 2010);
});

test('PATCH /:id/confirm: bereits gebucht → 400, unbekannt → 404', async () => {
  const booked = insertEntry({ title: 'da', amount: -5, category: 'food', date: '2038-06-01' });
  assert.equal((await call('PATCH', `/${booked}/confirm`, { body: {} })).status, 400);
  assert.equal((await call('PATCH', '/999999/confirm', { body: {} })).status, 404);
});

test('PATCH /:id/confirm: ungültiger Betrag oder Datum → 400', async () => {
  const id = insertEntry({ title: 'krumm', amount: -5, category: 'food', date: '2038-07-01', is_pending: 1 });
  assert.equal((await call('PATCH', `/${id}/confirm`, { body: { amount: 'viel' } })).status, 400);
  assert.equal((await call('PATCH', `/${id}/confirm`, { body: { date: '07.2038' } })).status, 400);
  // Nach zwei abgelehnten Anfragen steht die Buchung unverändert da.
  assert.equal(db.prepare('SELECT is_pending FROM budget_entries WHERE id = ?').get(id).is_pending, 1);
});

test('POST: recurrence_confirm reist mit und gilt nur für Serien', async () => {
  const series = await call('POST', '/', { body: {
    title: 'serie', amount: -30, category: 'food', date: '2038-08-01',
    is_recurring: 1, recurrence_confirm: 1,
  } });
  assert.equal(series.body.data.recurrence_confirm, 1);

  const single = await call('POST', '/', { body: {
    title: 'einzeln', amount: -30, category: 'food', date: '2038-08-02', recurrence_confirm: 1,
  } });
  assert.equal(single.body.data.recurrence_confirm, 0, 'ohne Serie gibt es nichts zu bestätigen');
});

test('POST & PUT: eine Einzelbuchung kann als erwartet gespeichert, bestätigt und zurückgestellt werden (#2534)', async () => {
  const acc = db.prepare("INSERT INTO budget_accounts (name, starting_balance, created_by) VALUES ('Giro 2534', 1000, ?)").run(A).lastInsertRowid;
  const created = await call('POST', '/', /** @type {any} */ ({ body: {
    title: 'Handwerker', amount: -250, category: 'housing', date: '2038-10-05',
    account_id: acc, is_pending: 1,
  } }));
  assert.equal(created.status, 201);
  assert.equal(created.body.data.is_pending, 1);
  assert.equal(created.body.data.recurrence_confirm, 0);
  const id = created.body.data.id;

  // Zählt in keiner Summe und keinem Kontostand, steht aber unter pending.
  const sumBefore = (await call('GET', '/summary?month=2038-10')).body.data;
  assert.equal(sumBefore.expenses, 0);
  assert.equal(sumBefore.balance, 0);
  assert.deepEqual(sumBefore.byCategory, []);
  assert.equal(sumBefore.pending.count, 1);
  assert.equal(sumBefore.pending.expenses, -250);
  const accBefore = (await call('GET', '/accounts')).body.data.accounts.find((/** @type {any} */ a) => a.id === acc);
  assert.equal(accBefore.current_balance, 1000);
  assert.equal(accBefore.projected_balance, 1000);

  // Teil-Update ohne is_pending behält den erwarteten Status bei.
  const renamed = await call('PUT', `/${id}`, /** @type {any} */ ({ body: { title: 'Handwerker Rechnung' } }));
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.data.is_pending, 1);

  // Bestätigen über PATCH /:id/confirm bucht den Eintrag mit korrigiertem Betrag.
  const confirmed = await call('PATCH', `/${id}/confirm`, /** @type {any} */ ({ body: { amount: 240, date: '2038-10-06' } }));
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.data.is_pending, 0);
  assert.equal(confirmed.body.data.amount, -240);
  const sumBooked = (await call('GET', '/summary?month=2038-10')).body.data;
  assert.equal(sumBooked.expenses, -240);
  assert.equal(sumBooked.pending.count, 0);

  // Eine bereits gebuchte Einzelbuchung lässt sich per PUT wieder auf erwartet stellen (1A).
  const reverted = await call('PUT', `/${id}`, /** @type {any} */ ({ body: { is_pending: true } }));
  assert.equal(reverted.status, 200);
  assert.equal(reverted.body.data.is_pending, 1);
  assert.equal((await call('GET', '/summary?month=2038-10')).body.data.expenses, 0);

  // Und per PUT auch wieder direkt als gebucht speichern.
  const rebooked = await call('PUT', `/${id}`, /** @type {any} */ ({ body: { is_pending: 0 } }));
  assert.equal(rebooked.status, 200);
  assert.equal(rebooked.body.data.is_pending, 0);
  assert.equal((await call('GET', '/summary?month=2038-10')).body.data.expenses, -240);

  // Eine Darlehensrate ist bereits gezahlt und bleibt auch bei is_pending: 1 gebucht.
  const loan = db.prepare(`INSERT INTO budget_loans (title, borrower, total_amount, installment_count, start_month, created_by)
                           VALUES ('Kredit 2534','Bank',1000,10,'2038-01',?)`).run(A).lastInsertRowid;
  const rateEntryId = insertEntry({ title: 'Rate 1', amount: -100, category: 'financial_other', date: '2038-10-10' });
  db.prepare(`INSERT INTO budget_loan_payments (loan_id, installment_number, amount, paid_date, budget_entry_id, created_by)
              VALUES (?,1,100,'2038-10-10',?,?)`).run(loan, rateEntryId, A);
  const rateEdit = await call('PUT', `/${rateEntryId}`, /** @type {any} */ ({ body: { is_pending: 1 } }));
  assert.equal(rateEdit.status, 200);
  assert.equal(rateEdit.body.data.is_pending, 0, 'Darlehensrate darf nicht in den erwarteten Zustand wechseln');
});

// --------------------------------------------------------
// Zustaendige je Buchung (#1057) - ein Etikett, das kein Geld bewegt
// --------------------------------------------------------

test('POST: responsible_user_ids legt die Zustaendigen an', async () => {
  const r = await call('POST', '/', { body: {
    title: 'Wasser', amount: -42, category: 'housing', date: '2038-09-01',
    responsible_user_ids: [A, B],
  } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.data.responsible_users.map((u) => u.id).sort(), [A, B].sort());
});

test('PUT ohne das Feld laesst die Zustaendigen stehen, ein leeres Array raeumt sie ab', async () => {
  // Der wichtigere der beiden Faelle ist der erste: ein Teil-Request, der nur
  // den Betrag korrigiert, darf die Zuordnung nicht stillschweigend loeschen.
  const created = await call('POST', '/', { body: {
    title: 'Strom', amount: -80, category: 'housing', date: '2038-09-02', responsible_user_ids: [A],
  } });
  const id = created.body.data.id;

  const partial = await call('PUT', `/${id}`, { body: {
    title: 'Strom', amount: -90, category: 'housing', date: '2038-09-02',
  } });
  assert.deepEqual(partial.body.data.responsible_users.map((u) => u.id), [A], 'ohne Feld unveraendert');

  const cleared = await call('PUT', `/${id}`, { body: {
    title: 'Strom', amount: -90, category: 'housing', date: '2038-09-02', responsible_user_ids: [],
  } });
  assert.deepEqual(cleared.body.data.responsible_users, [], 'leeres Array heisst niemand');
});

test('POST: eine unbekannte User-ID faellt weg, ohne den Request zu kippen', async () => {
  // Die Auswahl kann eine Person nennen, die zwischen Laden und Absenden
  // entfernt wurde - das ist kein Fehler des Aufrufers.
  const r = await call('POST', '/', { body: {
    title: 'Gas', amount: -60, category: 'housing', date: '2038-09-03',
    responsible_user_ids: [A, 999999],
  } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.data.responsible_users.map((u) => u.id), [A]);
});

test('PUT /:id/series: kuenftige Instanzen ziehen nach, bereits gebuchte nicht', async () => {
  const series = await call('POST', '/', { body: {
    title: 'Abschlag', amount: -50, category: 'housing', date: '2020-01-05',
    is_recurring: 1, recurrence_interval: 'monthly', responsible_user_ids: [A],
  } });
  const pid = series.body.data.id;

  // Eine Instanz in der Vergangenheit und eine in der Zukunft materialisieren,
  // BEVOR die Serie umgeschrieben wird - sonst entstuenden beide erst danach
  // und trueden ohnehin den neuen Stand.
  const past = insertEntry({
    title: 'Abschlag', amount: -50, category: 'housing', date: '2020-02-05', recurrence_parent_id: pid,
  });
  const future = insertEntry({
    title: 'Abschlag', amount: -50, category: 'housing', date: '2038-02-05', recurrence_parent_id: pid,
  });
  db.prepare('INSERT INTO budget_entry_responsibles (entry_id, user_id) VALUES (?, ?), (?, ?)')
    .run(past, A, future, A);

  await call('PUT', `/${pid}/series`, { body: {
    title: 'Abschlag', amount: -50, category: 'housing', responsible_user_ids: [B],
  } });

  const who = (id) => db.prepare('SELECT user_id FROM budget_entry_responsibles WHERE entry_id = ? ORDER BY user_id').all(id).map((r) => r.user_id);
  // Bis #1035 trug das Original hier [B]: es war zugleich die Vorlage. Die
  // erste Buchung ist aber vom 05.01.2020 - wer damals zustaendig war, bleibt
  // es, genau wie an der Instanz vom Februar.
  assert.deepEqual(who(pid), [A], 'die erste Buchung von 2020 bleibt, wie sie war');
  assert.deepEqual(who(future), [B], 'kuenftige Instanz zieht nach');
  assert.deepEqual(who(past), [A], 'eine gebuchte Vergangenheit bleibt, wie sie war');
  const fresh = await generatedIn('2099-04', pid);
  assert.deepEqual(who(fresh.id), [B], 'ein neu entstehendes Vorkommen erbt die neue Zustaendigkeit');
});

// ── GET /?q= - Suche im Hauptbuch (Re-Critique 2026-09-27, C6) ───────────────
//
// "Wann war die letzte Zahnarztrechnung?" hiess bisher Monate blaettern: die
// Liste kannte nur einen Monat. `q` sucht ueber ALLE Monate, im Wortinneren,
// ohne Ruecksicht auf Gross-/Kleinschreibung und Akzente - und nur in dem, was
// der Betrachter sehen darf: private Buchungen anderer fehlen, und von einer
// fremden "nur Betrag"-Buchung ist der Titel verdeckt, also findet er sie nicht.

test('GET /?q=: findet Wortteile ueber alle Monate, neueste zuerst', async () => {
  insertEntry({ title: 'Zahnarztrechnung Dr. Müller', amount: -80, date: '2033-02-03' });
  insertEntry({ title: 'ZAHNARZT Kontrolle', amount: -40, date: '2033-07-19' });
  insertEntry({ title: 'Kieferorthopaede', amount: -99, date: '2033-05-01' });
  const r = await call('GET', '/?q=arzt');
  assert.equal(r.status, 200);
  const titles = r.body.data.map((e) => e.title);
  assert.deepEqual(titles.filter((t) => /arzt/i.test(t)), ['ZAHNARZT Kontrolle', 'Zahnarztrechnung Dr. Müller']);
  assert.ok(!titles.includes('Kieferorthopaede'));
  // Akzente fallen beidseitig weg: "muller" findet "Müller".
  const umlaut = await call('GET', '/?q=muller');
  assert.ok(umlaut.body.data.some((e) => e.title === 'Zahnarztrechnung Dr. Müller'));
});

test('GET /?q=: % und _ sind Zeichen, keine Platzhalter', async () => {
  insertEntry({ title: 'Rabatt 50% Schuhe', amount: -30, date: '2033-03-03' });
  insertEntry({ title: 'Rabatt 500 Schuhe', amount: -30, date: '2033-03-04' });
  insertEntry({ title: 'snake_case Kurs', amount: -12, date: '2033-03-05' });
  insertEntry({ title: 'snakeXcase Kurs', amount: -12, date: '2033-03-06' });
  const pct = await call('GET', `/?q=${encodeURIComponent('50%')}`);
  assert.deepEqual(pct.body.data.map((e) => e.title), ['Rabatt 50% Schuhe']);
  const under = await call('GET', `/?q=${encodeURIComponent('e_c')}`);
  assert.deepEqual(under.body.data.map((e) => e.title), ['snake_case Kurs']);
});

test('GET /?q=: fremde private Buchungen fehlen, verdeckte Titel werden nicht gefunden', async () => {
  setMode('personal');
  insertEntry({ title: 'Geheimgeschenk privat', amount: -50, date: '2033-09-01', created_by: B, owner_id: B, visibility: 'private' });
  insertEntry({ title: 'Geheimgeschenk betrag', amount: -60, date: '2033-09-02', created_by: B, owner_id: B, visibility: 'shared_amount' });
  insertEntry({ title: 'Geheimgeschenk offen', amount: -70, date: '2033-09-03', created_by: B, owner_id: B, visibility: 'shared' });
  const r = await call('GET', '/?q=geheim&scope=household', { as: { id: A, role: 'member' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data.map((e) => e.title), ['Geheimgeschenk offen']);
  const owner = await call('GET', '/?q=geheim&scope=mine', { as: { id: B, role: 'member' } });
  assert.equal(owner.body.data.length, 3, 'die eigene Buchung findet ihr Besitzer in jeder Stufe');
});

test('GET /?q=: begrenzt die Treffer und sagt es', async () => {
  for (let i = 0; i < 205; i += 1) insertEntry({ title: `Kaffeebar ${i}`, amount: -3, date: `2034-01-${String((i % 28) + 1).padStart(2, '0')}` });
  const r = await call('GET', '/?q=kaffeebar');
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 200);
  assert.equal(r.body.meta?.truncated, true);
  const leer = await call('GET', '/?q=%20%20');
  assert.equal(leer.status, 400, 'eine leere Suche ist keine Monatsliste ohne Monat');
});

// ── #1545: die Serie hat ihren eigenen Starttag ─────────────────────────────
//
// Bis v228 war der Starttag das Datum der ersten Buchung: occurrenceDatesInMonth()
// leitet jedes spaetere Vorkommen aus ihm ab. Eine Korrektur NUR der ersten
// Buchung ("abgebucht am 6., nicht am 5.") verschob deshalb das Raster jedes
// Vorkommens, das noch nicht angelegt war. Seit v229 steht der Starttag in der
// Definition; verlegen laesst er sich nur ausdruecklich ueber `start_date`.

const seriesDates = (anchorId, month) => db.prepare(
  'SELECT date FROM budget_entries WHERE recurrence_parent_id = ? AND date BETWEEN ? AND ? ORDER BY date'
).all(anchorId, `${month}-01`, `${month}-31`).map((r) => r.date);
const startOf = (anchorId) => db.prepare('SELECT start_date FROM budget_series WHERE anchor_id = ?').get(anchorId)?.start_date;

test('#1545: Datumskorrektur NUR der ersten Buchung verschiebt keine kuenftigen Vorkommen (monatlich)', async () => {
  const pid = insertEntry({ title: 'Miete 1545', amount: -900, date: '2000-01-05', is_recurring: 1 });
  const r = await call('PUT', `/${pid}`, { body: { date: '2000-01-06' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.date, '2000-01-06', 'die Buchung selbst ist korrigiert');
  await generatedIn('2099-12', pid);
  assert.deepEqual(seriesDates(pid, '2099-12'), ['2099-12-05'], 'das Raster bleibt am 5.');
  assert.equal(startOf(pid), '2000-01-05');
});

test('#1545: Datumskorrektur NUR der ersten Buchung laesst auch das Wochenraster stehen', async () => {
  // Alle zwei Wochen ab Mittwoch, 5.1.2000 - korrigiert auf Donnerstag, den 6.
  // Bis v228 lagen danach ALLE kuenftigen Vorkommen auf einem Donnerstag.
  const pid = insertEntry({ title: 'Kurs 1545', amount: -20, date: '2000-01-05', is_recurring: 1, recurrence_interval: 'weekly' });
  db.prepare('UPDATE budget_entries SET recurrence_interval_count = 2 WHERE id = ?').run(pid);
  const before = (await call('PUT', `/${pid}`, { body: { date: '2000-01-06' } })).status;
  assert.equal(before, 200);
  await generatedIn('2099-12', pid);
  const dates = seriesDates(pid, '2099-12');
  assert.ok(dates.length >= 2);
  for (const d of dates) {
    assert.equal(new Date(`${d}T00:00:00Z`).getUTCDay(), 3, `${d} liegt auf einem Mittwoch wie der Starttag`);
  }
});

test('#1545: "alle kuenftigen" mit start_date verlegt das Raster, die gebuchte erste Buchung bleibt', async () => {
  const pid = insertEntry({ title: 'Strom 1545', amount: -80, date: '2000-01-05', is_recurring: 1 });
  await generatedIn('2099-11', pid);
  assert.deepEqual(seriesDates(pid, '2099-11'), ['2099-11-05']);
  const r = await call('PUT', `/${pid}/series`, { body: { start_date: '2000-01-06' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.series.start_date, '2000-01-06');
  assert.equal(r.body.data.date, '2000-01-05', 'die erste Buchung ist gebucht und behaelt ihr Datum');
  assert.deepEqual(seriesDates(pid, '2099-11'), [], 'die kuenftige Instanz faellt wie bei einem Rhythmuswechsel');
  await generatedIn('2099-11', pid);
  assert.deepEqual(seriesDates(pid, '2099-11'), ['2099-11-06'], 'und entsteht am neuen Tag neu');
});

test('#1545: `date` im Serien-Body bleibt wirkungslos, nur start_date verlegt den Starttag', async () => {
  const pid = insertEntry({ title: 'Wasser 1545', amount: -30, date: '2000-01-05', is_recurring: 1 });
  await generatedIn('2099-10', pid);
  const r = await call('PUT', `/${pid}/series`, { body: { title: 'Wasser neu', date: '2000-01-09' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.series.start_date, '2000-01-05');
  assert.deepEqual(seriesDates(pid, '2099-10'), ['2099-10-05']);
});

test('#1545: liegt die erste Buchung noch vor uns, zieht sie mit dem Starttag mit', async () => {
  const pid = insertEntry({ title: 'Abo 1545', amount: -10, date: '2099-06-05', is_recurring: 1 });
  const r = await call('PUT', `/${pid}/series`, { body: { start_date: '2099-06-07' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.date, '2099-06-07');
  assert.equal(startOf(pid), '2099-06-07');
  await generatedIn('2099-07', pid);
  assert.deepEqual(seriesDates(pid, '2099-07'), ['2099-07-07']);
  assert.deepEqual(seriesDates(pid, '2099-06'), [], 'der Starttag ist die erste Buchung, keine zweite');
});

test('#1545: ein Starttag ab heute bei gebuchter erster Buchung bekommt sein Vorkommen', async () => {
  // Der Monatsaufruf legt den Starttag nie an - das ist die erste Buchung. Bleibt
  // die gebucht stehen, haette der neue Starttag sonst keine Buchung.
  const pid = insertEntry({ title: 'Garten 1545', amount: -15, date: '2000-01-05', is_recurring: 1 });
  const r = await call('PUT', `/${pid}/series`, { body: { start_date: '2099-03-06' } });
  assert.equal(r.status, 200);
  assert.deepEqual(seriesDates(pid, '2099-03'), ['2099-03-06']);
  await generatedIn('2099-03', pid);
  assert.deepEqual(seriesDates(pid, '2099-03'), ['2099-03-06'], 'kein zweites am selben Tag');
  await generatedIn('2099-02', pid);
  assert.deepEqual(seriesDates(pid, '2099-02'), [], 'vor dem neuen Starttag entsteht nichts');
  await generatedIn('2099-04', pid);
  assert.deepEqual(seriesDates(pid, '2099-04'), ['2099-04-06']);
});

test('#1545: ein ungueltiger Starttag wird abgewiesen', async () => {
  const pid = insertEntry({ title: 'Fehler 1545', amount: -1, date: '2000-01-05', is_recurring: 1 });
  for (const start_date of ['2000-02-30', '05.01.2000', null]) {
    const r = await call('PUT', `/${pid}/series`, { body: { start_date } });
    assert.equal(r.status, 400, String(start_date));
  }
  assert.equal(startOf(pid), '2000-01-05');
});

test('#1545: vor den Monat der gebuchten ersten Buchung laesst sich der Starttag nicht legen', async () => {
  // Der Monatsaufruf laesst nur den MONAT des Starttags aus - er gehoert der
  // ersten Buchung. Laege der Starttag einen Monat frueher, entstuende im Monat
  // der ersten Buchung ein zweites Vorkommen neben ihr (Review-Befund in #1585),
  // und davor Buchungen, die es vor dem Beginn der Serie nie gab.
  const pid = insertEntry({ title: 'Frueher 1545', amount: -50, date: '2000-02-05', is_recurring: 1 });
  const r = await call('PUT', `/${pid}/series`, { body: { start_date: '2000-01-05' } });
  assert.equal(r.status, 400);
  assert.equal(startOf(pid), '2000-02-05');
  await generatedIn('2000-02', pid);
  assert.deepEqual(seriesDates(pid, '2000-02'), [], 'keine Doublette neben der ersten Buchung');
  // Im selben Monat bleibt es erlaubt: "ab jetzt am 4. statt am 5.".
  const same = await call('PUT', `/${pid}/series`, { body: { start_date: '2000-02-04' } });
  assert.equal(same.status, 200);
  assert.equal(startOf(pid), '2000-02-04');
  await generatedIn('2000-02', pid);
  assert.deepEqual(seriesDates(pid, '2000-02'), []);
});

test('#1545: liegt die erste Buchung noch vor uns, darf der Starttag auch frueher liegen - sie zieht mit', async () => {
  const pid = insertEntry({ title: 'Vorgezogen 1545', amount: -50, date: '2099-08-05', is_recurring: 1 });
  const r = await call('PUT', `/${pid}/series`, { body: { start_date: '2099-06-05' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.date, '2099-06-05');
  await generatedIn('2099-06', pid);
  assert.deepEqual(seriesDates(pid, '2099-06'), []);
  await generatedIn('2099-07', pid);
  assert.deepEqual(seriesDates(pid, '2099-07'), ['2099-07-05']);
});

// Review-Befund in #1585: nach einem verlegten Starttag (oder einem neuen
// Rhythmus) raeumt die Serien-Aenderung nur ab heute ab. Ein vergangener Monat,
// der seine Vorkommen schon hat, bekam beim naechsten Aufruf ein zweites auf
// dem neuen Raster daneben - zwei Buchungen fuer einen Zeitraum, beide in jeder
// Summe und im Kontosaldo. Vor heute wird deshalb nach einer Rasteraenderung
// nichts mehr erzeugt.

test('#1545: ein verlegter Starttag legt in vergangenen Monaten kein zweites Vorkommen an', async () => {
  const pid = insertEntry({ title: 'Raster 1545', amount: -70, date: '2000-01-05', is_recurring: 1 });
  await generatedIn('2000-03', pid);
  await generatedIn('2000-08', pid);
  assert.deepEqual(seriesDates(pid, '2000-03'), ['2000-03-05']);
  // Tag im selben Monat wie die erste Buchung verschoben ...
  assert.equal((await call('PUT', `/${pid}/series`, { body: { start_date: '2000-01-04' } })).status, 200);
  await generatedIn('2000-03', pid);
  assert.deepEqual(seriesDates(pid, '2000-03'), ['2000-03-05'], 'Maerz bleibt bei seiner einen Buchung');
  // ... und in einen spaeteren vergangenen Monat.
  assert.equal((await call('PUT', `/${pid}/series`, { body: { start_date: '2000-06-20' } })).status, 200);
  await generatedIn('2000-08', pid);
  assert.deepEqual(seriesDates(pid, '2000-08'), ['2000-08-05'], 'August ebenso');
  await generatedIn('2099-08', pid);
  assert.deepEqual(seriesDates(pid, '2099-08'), ['2099-08-20'], 'ab heute gilt das neue Raster');
});

test('#1545: auch ein neuer Rhythmus legt in vergangenen Monaten kein zweites Vorkommen an', async () => {
  const pid = insertEntry({ title: 'Rhythmus 1545', amount: -70, date: '2000-01-05', is_recurring: 1 });
  await generatedIn('2000-03', pid);
  assert.equal((await call('PUT', `/${pid}/series`, {
    body: { recurrence_interval: 'weekly', recurrence_interval_count: 1 },
  })).status, 200);
  await generatedIn('2000-03', pid);
  assert.deepEqual(seriesDates(pid, '2000-03'), ['2000-03-05'], 'keine Wochentermine neben der Maerz-Buchung');
  await generatedIn('2099-08', pid);
  assert.ok(seriesDates(pid, '2099-08').length >= 4, 'ab heute woechentlich');
});

// Entscheidung in #1585 ("Vergangenheit einfrieren"): vor einer Rasteraenderung
// entstehen alle noch fehlenden Vorkommen vom Start bis gestern im ALTEN Raster.
// Ohne das bliebe ein vergangener Monat, der nie aufgeschlagen wurde, leer -
// vor grid_from entsteht nichts mehr, und das alte Raster kennt danach niemand.

test('#1585: ein nie geoeffneter vergangener Monat traegt nach einem Rhythmuswechsel die alten Buchungen', async () => {
  const pid = insertEntry({ title: 'Einfrieren R 1545', amount: -40, date: '2000-01-05', is_recurring: 1 });
  const r = await call('PUT', `/${pid}/series`, {
    body: { title: 'Neuer Titel', recurrence_interval: 'weekly', recurrence_interval_count: 1 },
  });
  assert.equal(r.status, 200);
  await generatedIn('2000-05', pid);
  assert.deepEqual(seriesDates(pid, '2000-05'), ['2000-05-05'], 'Mai 2000 im alten, monatlichen Raster');
  const may = db.prepare("SELECT title FROM budget_entries WHERE recurrence_parent_id = ? AND date = '2000-05-05'").get(pid);
  assert.equal(may.title, 'Einfrieren R 1545', 'mit den Werten vor der Aenderung');
  await generatedIn('2099-08', pid);
  assert.ok(seriesDates(pid, '2099-08').length >= 4, 'ab heute woechentlich');
});

test('#1585: ein nie geoeffneter vergangener Monat traegt nach einem verlegten Starttag die alten Buchungen', async () => {
  const pid = insertEntry({ title: 'Einfrieren S 1545', amount: -40, date: '2000-01-05', is_recurring: 1 });
  assert.equal((await call('PUT', `/${pid}/series`, { body: { start_date: '2000-01-20' } })).status, 200);
  await generatedIn('2003-07', pid);
  assert.deepEqual(seriesDates(pid, '2003-07'), ['2003-07-05']);
  await generatedIn('2099-08', pid);
  assert.deepEqual(seriesDates(pid, '2099-08'), ['2099-08-20']);
});

test('#1585: Einfrieren legt nichts doppelt an und keinen geloeschten Monat wieder an', async () => {
  const pid = insertEntry({ title: 'Einfrieren D 1545', amount: -40, date: '2000-01-05', is_recurring: 1 });
  await generatedIn('2000-02', pid);
  await generatedIn('2000-03', pid);
  const march = db.prepare("SELECT id FROM budget_entries WHERE recurrence_parent_id = ? AND date = '2000-03-05'").get(pid).id;
  assert.equal((await call('DELETE', `/${march}`)).status, 204);
  assert.equal((await call('PUT', `/${pid}/series`, { body: { recurrence_interval_count: 2 } })).status, 200);
  assert.deepEqual(seriesDates(pid, '2000-02'), ['2000-02-05']);
  assert.deepEqual(seriesDates(pid, '2000-03'), [], 'die geloeschte Maerz-Buchung bleibt geloescht');
  const perMonth = db.prepare(`
    SELECT strftime('%Y-%m', date) AS m, COUNT(*) AS c FROM budget_entries
    WHERE recurrence_parent_id = ? GROUP BY m HAVING c > 1
  `).all(pid);
  assert.deepEqual(perMonth, [], 'kein Monat mit zwei Buchungen');
});

test('#1585: Rhythmuswechsel ueber PUT /:id an der ersten Buchung - Vergangenheit eingefroren, ab heute neu, keine Doubletten', async () => {
  const pid = insertEntry({ title: 'Einfrieren A 1545', amount: -40, date: '2000-01-05', is_recurring: 1 });
  await generatedIn('2000-03', pid);
  await generatedIn('2099-08', pid);
  assert.deepEqual(seriesDates(pid, '2099-08'), ['2099-08-05']);
  const r = await call('PUT', `/${pid}`, { body: { recurrence_interval: 'weekly', recurrence_interval_count: 1 } });
  assert.equal(r.status, 200);
  assert.deepEqual(seriesDates(pid, '2099-08'), [], 'das kuenftige Vorkommen im alten Raster ist weg');
  await generatedIn('2000-03', pid);
  assert.deepEqual(seriesDates(pid, '2000-03'), ['2000-03-05'], 'kein Wochentermin neben der Maerz-Buchung');
  await generatedIn('2001-06', pid);
  assert.deepEqual(seriesDates(pid, '2001-06'), ['2001-06-05'], 'nie geoeffneter Monat im alten Raster');
  await generatedIn('2099-08', pid);
  const aug = seriesDates(pid, '2099-08');
  assert.ok(aug.length >= 4, 'ab heute woechentlich');
  for (const d of aug) {
    assert.equal(new Date(`${d}T00:00:00Z`).getUTCDay(), 3, `${d}: nur Mittwoche wie der Starttag, kein Rest des alten Rasters`);
  }
});

// --- #1668: jede Absage der Budget-Routen traegt ihren Grund -----------------
// Die Seite schrieb an 13 Stellen den Satz des Servers in einen Toast. Damit sie
// stattdessen ihren eigenen Satz am richtigen Feld zeigen kann, nennt jede 400
// und 409 der Schreibrouten einen `reason`. Der Satz in `error` ist die
// zugesagte Antwort der API und bleibt Wort fuer Wort - mit einer Ausnahme:
// validateAccountRef antwortete deutsch ("Konto nicht gefunden."), das war ein
// Fehler und heisst jetzt "Account not found.".
// Nachtrag: die deutschen Feldnamen und Saetze, die diese Tabelle damals
// woertlich festhielt ("Titel is required.", "Intervall-Anzahl muss ..."), sind
// seither englisch; Status und `reason` jeder Zeile sind dieselben geblieben.
// Dass keiner zurueckkommt, haelt test:budget-error-language.
test('#1668: jede Absage von Buchung, Serie, Konto, Kategorie und Rate nennt ihren Grund, der Satz bleibt', async () => {
  setMode('shared');
  const ADM = { id: ADMIN, role: 'admin' };
  // Seit #2810 weist das Schema Typ, Werteliste und Muster ab, bevor der
  // Handler seinen Grund sagt: diese Faelle antworten mit `validation` und dem
  // Feld (bis dahin der Grund des Handlers, z. B. `entry_date_invalid`).
  const schemaRefusal = (/** @type {string} */ field, /** @type {string} */ rule) => ({
    status: 400, reason: 'validation', error: 'The request does not match the documented schema.',
    fields: [{ path: `body/${field}`, rule }],
  });
  const EXPECTED = {
    'e-title': { status: 400, reason: 'entry_title_invalid', error: 'Title may be at most 200 characters long.' },
    'e-amount': { status: 400, reason: 'entry_amount_invalid', error: 'Amount is required.' },
    'e-category': { status: 400, reason: 'entry_category_invalid', error: 'Category must be one of: Erwerbseinkommen, Geschenke & Transfers, Kapitalerträge, Sonstiges Einkommen, Sozialleistungen, education, financial_other, food, housing, leisure, personal_health, shopping_clothing, subscriptions, transport.' },
    'e-date': schemaRefusal('date', 'pattern'),
    'e-interval': schemaRefusal('recurrence_interval', 'enum'),
    'e-count': { status: 400, reason: 'entry_interval_count_invalid', error: 'Interval count must be between 1 and 99.' },
    'e-sub': { status: 400, reason: 'entry_subcategory_invalid', error: 'Invalid subcategory.' },
    'e-account': { status: 400, reason: 'entry_account_invalid', error: 'Account not found.' },
    'e-account-nan': schemaRefusal('account_id', 'type'),
    'e-two': schemaRefusal('date', 'pattern'),
    'p-title': { status: 400, reason: 'entry_title_invalid', error: 'Title may be at most 200 characters long.' },
    'p-amount': schemaRefusal('amount', 'type'),
    'p-category': { status: 400, reason: 'entry_category_invalid', error: 'Category must be one of: Erwerbseinkommen, Geschenke & Transfers, Kapitalerträge, Sonstiges Einkommen, Sozialleistungen, education, financial_other, food, housing, leisure, personal_health, shopping_clothing, subscriptions, transport.' },
    'p-date': schemaRefusal('date', 'pattern'),
    'p-interval': schemaRefusal('recurrence_interval', 'enum'),
    'p-count': { status: 400, reason: 'entry_interval_count_invalid', error: 'Interval count must be between 1 and 99.' },
    'p-sub': { status: 400, reason: 'entry_subcategory_invalid', error: 'Invalid subcategory.' },
    'p-account': { status: 400, reason: 'entry_account_invalid', error: 'Account not found.' },
    's-notrec': { status: 400, reason: 'entry_not_recurring', error: 'Not a recurring entry.' },
    'sd-notrec': { status: 400, reason: 'entry_not_recurring', error: 'Not a recurring entry.' },
    'c-booked': { status: 400, reason: 'entry_already_booked', error: 'Entry is already booked.' },
    's-title': { status: 400, reason: 'entry_title_invalid', error: 'Title may be at most 200 characters long.' },
    's-amount': schemaRefusal('amount', 'type'),
    's-category': { status: 400, reason: 'entry_category_invalid', error: 'Category must be one of: Erwerbseinkommen, Geschenke & Transfers, Kapitalerträge, Sonstiges Einkommen, Sozialleistungen, education, financial_other, food, housing, leisure, personal_health, shopping_clothing, subscriptions, transport.' },
    's-interval': schemaRefusal('recurrence_interval', 'enum'),
    's-count': { status: 400, reason: 'entry_interval_count_invalid', error: 'Interval count must be between 1 and 99.' },
    's-start': schemaRefusal('start_date', 'pattern'),
    's-end': { status: 400, reason: 'series_end_refused', error: 'A series edit cannot end the series. To end it, set is_recurring to false on its first entry (PUT /budget/:id) or delete it (DELETE /budget/:id/series).' },
    's-account': { status: 400, reason: 'entry_account_invalid', error: 'Account not found.' },
    's-early': { status: 400, reason: 'series_start_too_early', error: 'The start day of a series cannot lie in a month before its first entry once that entry is booked.' },
    'c-amount': schemaRefusal('amount', 'type'),
    'c-date': schemaRefusal('date', 'pattern'),
    'a-name': { status: 400, reason: 'account_name_invalid', error: 'Name is required.' },
    'a-type': schemaRefusal('type', 'enum'),
    'a-balance': schemaRefusal('starting_balance', 'type'),
    'a-color': { status: 400, reason: 'account_color_invalid', error: 'Color must be a valid HEX color (#RRGGBB).' },
    'a-bank': { status: 400, reason: 'account_credit_bank_invalid', error: 'Bank may be at most 100 characters long.' },
    'a-limit': schemaRefusal('credit_limit', 'type'),
    'a-limit-neg': { status: 400, reason: 'account_credit_limit_invalid', error: 'Credit limit must not be negative.' },
    'ap-name': { status: 400, reason: 'account_name_invalid', error: 'Name is required.' },
    'ap-type': schemaRefusal('type', 'enum'),
    'ap-balance': schemaRefusal('starting_balance', 'type'),
    'ap-color': { status: 400, reason: 'account_color_invalid', error: 'Color must be a valid HEX color (#RRGGBB).' },
    'ap-bank': { status: 400, reason: 'account_credit_bank_invalid', error: 'Bank may be at most 100 characters long.' },
    'ap-limit': schemaRefusal('credit_limit', 'type'),
    'ap-limit-neg': { status: 400, reason: 'account_credit_limit_invalid', error: 'Credit limit must not be negative.' },
    'k-name': { status: 400, reason: 'category_name_invalid', error: 'Name is required.' },
    'k-type': schemaRefusal('type', 'enum'),
    'k-dup': { status: 409, reason: 'category_exists', error: 'Category already exists.' },
    'kp-name': { status: 400, reason: 'category_name_invalid', error: 'Name is required.' },
    'kr-type': schemaRefusal('type', 'enum'),
    'ks-name': { status: 400, reason: 'subcategory_name_invalid', error: 'Name is required.' },
    'ks-dup': { status: 409, reason: 'subcategory_exists', error: 'Subcategory already exists.' },
    'ksp-name': { status: 400, reason: 'subcategory_name_invalid', error: 'Name is required.' },
    'l-amount': schemaRefusal('amount', 'type'),
    'l-date': schemaRefusal('paid_date', 'pattern'),
    'l-number': { status: 400, reason: 'loan_payment_installment_invalid', error: 'Installment number is invalid.' },
    'l-zero': { status: 400, reason: 'loan_payment_amount_invalid', error: 'Amount must be greater than zero.' },
    'l-exceeds': { status: 400, reason: 'loan_payment_amount_exceeds', error: 'Amount cannot be greater than the remaining loan amount.' },
    'l-three': schemaRefusal('paid_date', 'pattern'),
    'l-paid': { status: 409, reason: 'loan_installment_paid', error: 'Installment already paid.' },
    'p-loan-zero': { status: 400, reason: 'entry_amount_invalid', error: 'Amount must be greater than zero.' },
    'p-loan-exceeds': { status: 400, reason: 'entry_amount_exceeds_loan', error: 'Amount cannot be greater than the remaining loan amount.' },
    'l-settled': { status: 409, reason: 'loan_settled', error: 'Loan is already paid.' },
  };
  const seen = [];
  const run = async (label, method, route, body) => {
    const r = await call(method, route, { as: ADM, body });
    const want = EXPECTED[label];
    assert.ok(want, `Vorbedingung: ${label} ist gefuehrt`);
    assert.deepEqual(
      { status: r.status, body: r.body },
      { status: want.status, body: { error: want.error, code: want.status, reason: want.reason, ...(want.fields ? { fields: want.fields } : {}) } },
      `${label}: ${method} ${route}`,
    );
    seen.push(label);
    return r;
  };
  const ok = { title: 'T', amount: -5, date: '2030-01-10' };
  const long = 'x'.repeat(300);
  await run('e-title', 'POST', '/', { title: long, amount: -5, date: '2030-01-10' });
  await run('e-amount', 'POST', '/', { title: 'T', date: '2030-01-10' });
  await run('e-category', 'POST', '/', { ...ok, category: 'nope' });
  await run('e-date', 'POST', '/', { ...ok, date: 'nope' });
  await run('e-interval', 'POST', '/', { ...ok, is_recurring: 1, recurrence_interval: 'hourly' });
  await run('e-count', 'POST', '/', { ...ok, is_recurring: 1, recurrence_interval_count: 0 });
  await run('e-sub', 'POST', '/', { ...ok, subcategory: 'nope' });
  await run('e-account', 'POST', '/', { ...ok, account_id: 987654 });
  await run('e-account-nan', 'POST', '/', { ...ok, account_id: 'abc' });
  await run('e-two', 'POST', '/', { date: 'nope' });
  const made = await call('POST', '/', { as: ADM, body: ok }); const id = made.body.data.id;
  await run('p-title', 'PUT', `/${id}`, { title: long });
  await run('p-amount', 'PUT', `/${id}`, { amount: 'abc' });
  await run('p-category', 'PUT', `/${id}`, { category: 'nope' });
  await run('p-date', 'PUT', `/${id}`, { date: 'nope' });
  await run('p-interval', 'PUT', `/${id}`, { recurrence_interval: 'hourly' });
  await run('p-count', 'PUT', `/${id}`, { recurrence_interval_count: 0 });
  await run('p-sub', 'PUT', `/${id}`, { subcategory: 'nope' });
  await run('p-account', 'PUT', `/${id}`, { account_id: 987654 });
  await run('s-notrec', 'PUT', `/${id}/series`, { title: 'X' });
  await run('sd-notrec', 'DELETE', `/${id}/series`);
  await run('c-booked', 'PATCH', `/${id}/confirm`, {});
  const rec = await call('POST', '/', { as: ADM, body: { ...ok, is_recurring: 1, recurrence_interval: 'monthly' } }); const rid = rec.body.data.id;
  await run('s-title', 'PUT', `/${rid}/series`, { title: long });
  await run('s-amount', 'PUT', `/${rid}/series`, { amount: 'abc' });
  await run('s-category', 'PUT', `/${rid}/series`, { category: 'nope' });
  await run('s-interval', 'PUT', `/${rid}/series`, { recurrence_interval: 'hourly' });
  await run('s-count', 'PUT', `/${rid}/series`, { recurrence_interval_count: 0 });
  await run('s-start', 'PUT', `/${rid}/series`, { start_date: 'nope' });
  await run('s-end', 'PUT', `/${rid}/series`, { is_recurring: false });
  await run('s-account', 'PUT', `/${rid}/series`, { account_id: 987654 });
  const old = await call('POST', '/', { as: ADM, body: { ...ok, date: '2020-06-15', is_recurring: 1, recurrence_interval: 'monthly' } });
  await run('s-early', 'PUT', `/${old.body.data.id}/series`, { start_date: '2020-05-01' });
  const pend = db.prepare("INSERT INTO budget_entries (title, amount, category, subcategory, date, is_pending, created_by, owner_id, visibility) VALUES ('P', -5, 'food', '', '2030-01-10', 1, ?, ?, 'shared')").run(ADMIN, ADMIN).lastInsertRowid;
  await run('c-amount', 'PATCH', `/${pend}/confirm`, { amount: 'abc' });
  await run('c-date', 'PATCH', `/${pend}/confirm`, { date: 'nope' });
  // Konten
  await run('a-name', 'POST', '/accounts', {});
  await run('a-type', 'POST', '/accounts', { name: 'N', type: 'nope' });
  await run('a-balance', 'POST', '/accounts', { name: 'N', starting_balance: 'abc' });
  await run('a-color', 'POST', '/accounts', { name: 'N', color: 'nope' });
  await run('a-bank', 'POST', '/accounts', { name: 'N', credit_bank: long });
  await run('a-limit', 'POST', '/accounts', { name: 'N', credit_limit: 'abc' });
  await run('a-limit-neg', 'POST', '/accounts', { name: 'N', credit_limit: -1 });
  const acc = await call('POST', '/accounts', { as: ADM, body: { name: 'Giro' } }); const aid = acc.body.data.id;
  await run('ap-name', 'PUT', `/accounts/${aid}`, { name: '' });
  await run('ap-type', 'PUT', `/accounts/${aid}`, { type: 'nope' });
  await run('ap-balance', 'PUT', `/accounts/${aid}`, { starting_balance: 'abc' });
  await run('ap-color', 'PUT', `/accounts/${aid}`, { color: 'nope' });
  await run('ap-bank', 'PUT', `/accounts/${aid}`, { credit_bank: long });
  await run('ap-limit', 'PUT', `/accounts/${aid}`, { credit_limit: 'abc' });
  await run('ap-limit-neg', 'PUT', `/accounts/${aid}`, { credit_limit: -1 });
  // Kategorien
  await run('k-name', 'POST', '/categories', {});
  await run('k-type', 'POST', '/categories', { name: 'Neu', type: 'nope' });
  const cat = await call('POST', '/categories', { as: ADM, body: { name: 'Probe1668' } }); const key = cat.body.data.key;
  await run('k-dup', 'POST', '/categories', { name: 'probe1668' });
  await run('kp-name', 'PUT', `/categories/${key}`, { name: '' });
  // `order` ist seit #2810 Pflicht und nicht leer; hier traegt es einen Schluessel, damit nur der Typ faellt.
  await run('kr-type', 'PATCH', '/categories/reorder', { type: 'nope', order: [key] });
  await run('ks-name', 'POST', `/categories/${key}/subcategories`, {});
  const sub = await call('POST', `/categories/${key}/subcategories`, { as: ADM, body: { name: 'Unter1668' } });
  await run('ks-dup', 'POST', `/categories/${key}/subcategories`, { name: 'unter1668' });
  await run('ksp-name', 'PUT', `/categories/${key}/subcategories/${sub.body.data.key}`, { name: '' });
  // Raten
  const loan = await call('POST', '/loans', { as: ADM, body: { borrower: 'R', title: 'R', total_amount: 1200, installment_count: 12, start_month: '2026-01' } });
  const lid = loan.body.data.id;
  await run('l-amount', 'POST', `/loans/${lid}/payments`, { amount: 'abc', paid_date: '2026-01-05' });
  await run('l-date', 'POST', `/loans/${lid}/payments`, { amount: 100, paid_date: 'nope' });
  await run('l-number', 'POST', `/loans/${lid}/payments`, { installment_number: 99, amount: 100, paid_date: '2026-01-05' });
  await run('l-zero', 'POST', `/loans/${lid}/payments`, { amount: 0, paid_date: '2026-01-05' });
  await run('l-exceeds', 'POST', `/loans/${lid}/payments`, { amount: 99999, paid_date: '2026-01-05' });
  await run('l-three', 'POST', `/loans/${lid}/payments`, { installment_number: 99, amount: 99999, paid_date: 'nope' });
  const pay = await call('POST', `/loans/${lid}/payments`, { as: ADM, body: { installment_number: 1, amount: 100, paid_date: '2026-01-05' } });
  await run('l-paid', 'POST', `/loans/${lid}/payments`, { installment_number: 1, amount: 100, paid_date: '2026-01-05' });
  const eid = pay.body.data?.payment?.budget_entry_id ?? db.prepare('SELECT budget_entry_id FROM budget_loan_payments WHERE loan_id = ?').get(lid).budget_entry_id;
  await run('p-loan-zero', 'PUT', `/${eid}`, { amount: 0 });
  await run('p-loan-exceeds', 'PUT', `/${eid}`, { amount: 99999 });
  const done = await call('POST', '/loans', { as: ADM, body: { borrower: 'S', title: 'S', total_amount: 100, installment_count: 1, start_month: '2026-01', paid_installments: 1 } });
  await run('l-settled', 'POST', `/loans/${done.body.data.id}/payments`, { amount: 10, paid_date: '2026-01-05' });

  // Zustaendig kann nur sein, wer zum Haushalt gehoert (#1207) - ein Gast der
  // geteilten Ausgaben nicht.
  const guest = db.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('gast1668','Gast','x','member')").run().lastInsertRowid;
  db.prepare('INSERT INTO split_expense_guest_users (user_id) VALUES (?)').run(guest);
  for (const [method, route, extra] of [['POST', '/', ok], ['PUT', `/${id}`, {}], ['PUT', `/${rid}/series`, {}]]) {
    const r = await call(method, route, { as: ADM, body: { ...extra, responsible_user_ids: [guest] } });
    assert.deepEqual(r.body, {
      error: `Only household members can be chosen here - user ${guest} is not a household member.`,
      code: 400,
      reason: 'entry_responsible_invalid',
    }, `${method} ${route}`);
  }
  assert.deepEqual(seen.sort(), Object.keys(EXPECTED).sort(), 'jeder gefuehrte Fall wurde gefahren');
});

// ── #1742: optional end date on a recurring series ──────────────────────────

test('#1742: PUT /:id/series stores end_date and returns it in series definition', async () => {
  const pid = insertEntry({ title: 'sub', amount: -30, category: 'subscriptions', date: '2099-02-01', is_recurring: 1 });
  const r = await call('PUT', `/${pid}/series`, { body: { end_date: '2099-12-01' } });
  assert.equal(r.status, 200, 'ok');
  assert.equal(r.body.data.series?.end_date, '2099-12-01', 'end_date in response');
  const row = db.prepare('SELECT end_date FROM budget_series WHERE anchor_id = ?').get(pid);
  assert.equal(row.end_date, '2099-12-01', 'end_date stored in DB');
});

test('#1742: PUT /:id/series with end_date = null clears it', async () => {
  const pid = insertEntry({ title: 'sub2', amount: -30, category: 'subscriptions', date: '2099-02-02', is_recurring: 1 });
  db.prepare('UPDATE budget_series SET end_date = ? WHERE anchor_id = ?').run('2099-12-01', pid);
  const r = await call('PUT', `/${pid}/series`, { body: { end_date: null } });
  assert.equal(r.status, 200, 'ok');
  assert.equal(r.body.data.series?.end_date, null, 'end_date cleared');
  const row = db.prepare('SELECT end_date FROM budget_series WHERE anchor_id = ?').get(pid);
  assert.equal(row.end_date, null, 'cleared in DB');
});

test('#1742: PUT /:id/series with invalid end_date → 400', async () => {
  const pid = insertEntry({ title: 'sub3', amount: -30, category: 'subscriptions', date: '2099-02-03', is_recurring: 1 });
  const r = await call('PUT', `/${pid}/series`, { body: { end_date: 'not-a-date' } });
  assert.equal(r.status, 400, 'validation error');
  assert.equal(r.body.reason, 'entry_end_date_invalid');
});

test('#1742: omitting end_date in PUT /:id/series leaves it unchanged', async () => {
  const pid = insertEntry({ title: 'sub4', amount: -30, category: 'subscriptions', date: '2099-02-04', is_recurring: 1 });
  db.prepare('UPDATE budget_series SET end_date = ? WHERE anchor_id = ?').run('2099-11-01', pid);
  const r = await call('PUT', `/${pid}/series`, { body: { title: 'Updated' } });
  assert.equal(r.status, 200, 'ok');
  assert.equal(r.body.data.series?.end_date, '2099-11-01', 'end_date unchanged');
});

test('#1742: PUT /:id/series deletes future non-pending entries past end_date', async () => {
  // Create a series with 3 future occurrences manually
  const anchor = insertEntry({ title: 'rent', amount: -900, category: 'housing', subcategory: 'rent_mortgage', date: '2090-01-01', is_recurring: 1, recurrence_interval: 'monthly' });
  db.prepare('INSERT OR IGNORE INTO budget_series (anchor_id, title, amount, category, subcategory, start_date, visibility) VALUES (?, ?, ?, ?, ?, ?, ?)').run(anchor, 'rent', -900, 'housing', 'rent_mortgage', '2090-01-01', 'shared');
  const inst1 = insertEntry({ title: 'rent', amount: -900, category: 'housing', subcategory: 'rent_mortgage', date: '2090-02-01', recurrence_parent_id: anchor, is_pending: 0 });
  const inst2 = insertEntry({ title: 'rent', amount: -900, category: 'housing', subcategory: 'rent_mortgage', date: '2090-03-01', recurrence_parent_id: anchor, is_pending: 0 });
  const inst3 = insertEntry({ title: 'rent', amount: -900, category: 'housing', subcategory: 'rent_mortgage', date: '2090-04-01', recurrence_parent_id: anchor, is_pending: 1 });

  const r = await call('PUT', `/${anchor}/series`, { body: { end_date: '2090-02-28' } });
  assert.equal(r.status, 200, 'ok');

  // inst1 (2090-02-01) is before end_date - stays
  assert.ok(db.prepare('SELECT id FROM budget_entries WHERE id = ?').get(inst1), 'inst1 before end_date stays');
  // inst2 (2090-03-01) is after end_date and future - removed
  assert.equal(db.prepare('SELECT id FROM budget_entries WHERE id = ?').get(inst2), undefined, 'inst2 after end_date removed');
  // inst3 (2090-04-01) is pending - removed
  assert.equal(db.prepare('SELECT id FROM budget_entries WHERE id = ?').get(inst3), undefined, 'pending inst3 removed');
});

test('#1742: PUT /:id/series keeps booked entries before today even when past end_date', async () => {
  // Create a past entry (before today) manually
  const anchor = insertEntry({ title: 'gym', amount: -50, category: 'personal_health', subcategory: 'gym_sports', date: '2020-01-01', is_recurring: 1, recurrence_interval: 'monthly' });
  db.prepare('INSERT OR IGNORE INTO budget_series (anchor_id, title, amount, category, subcategory, start_date, visibility) VALUES (?, ?, ?, ?, ?, ?, ?)').run(anchor, 'gym', -50, 'personal_health', 'gym_sports', '2020-01-01', 'shared');
  // A booked past occurrence - date is in the past, not pending
  const pastInst = insertEntry({ title: 'gym', amount: -50, category: 'personal_health', subcategory: 'gym_sports', date: '2020-06-01', recurrence_parent_id: anchor, is_pending: 0 });
  // A future occurrence
  const futureInst = insertEntry({ title: 'gym', amount: -50, category: 'personal_health', subcategory: 'gym_sports', date: '2099-01-01', recurrence_parent_id: anchor, is_pending: 0 });

  // Set end_date to 2020-05-31 - after start but before the past booked entry's month
  const r = await call('PUT', `/${anchor}/series`, { body: { end_date: '2020-05-31' } });
  assert.equal(r.status, 200, 'ok');

  // Past booked entry (2020-06-01) before today stays even though it is past end_date
  assert.ok(db.prepare('SELECT id FROM budget_entries WHERE id = ?').get(pastInst), 'past booked entry stays');
  // Future entry (2099-01-01) past end_date and >= today is removed
  assert.equal(db.prepare('SELECT id FROM budget_entries WHERE id = ?').get(futureInst), undefined, 'future entry removed');
});

// WARUM EIN EIGENER TEST FUER `OR is_pending = 1`: der Pending-Fall im Test
// darueber liegt in der Zukunft (2090), wo `date >= cutoffDate` ihn ohnehin
// entfernt - der Zweig selbst blieb ungeprueft (Review-Befund zu #1742). Ein
// ausstehendes Vorkommen VOR heute und NACH dem neuen Enddatum zeigt den
// Unterschied: eine gebuchte Zeile dort bliebe (siehe Test darueber), eine
// ausstehende nicht - sie wurde nie gebucht, es gibt nichts zu bewahren.
test('#1742: PUT /:id/series entfernt eine ausstehende Instanz vor heute, wenn sie nach dem Enddatum liegt', async () => {
  const anchor = insertEntry({ title: 'gym2', amount: -50, category: 'personal_health', subcategory: 'gym_sports', date: '2020-01-01', is_recurring: 1, recurrence_interval: 'monthly' });
  db.prepare('INSERT OR IGNORE INTO budget_series (anchor_id, title, amount, category, subcategory, start_date, visibility) VALUES (?, ?, ?, ?, ?, ?, ?)').run(anchor, 'gym2', -50, 'personal_health', 'gym_sports', '2020-01-01', 'shared');
  // Ausstehend, aber vor heute datiert - anders als eine bereits gebuchte Zeile nie verbucht
  const pendingPast = insertEntry({ title: 'gym2', amount: -50, category: 'personal_health', subcategory: 'gym_sports', date: '2020-06-01', recurrence_parent_id: anchor, is_pending: 1 });

  const r = await call('PUT', `/${anchor}/series`, { body: { end_date: '2020-05-31' } });
  assert.equal(r.status, 200, 'ok');
  assert.equal(db.prepare('SELECT id FROM budget_entries WHERE id = ?').get(pendingPast), undefined,
    'ausstehende Instanz vor heute, aber nach dem Enddatum, wird entfernt');
});

test('#1742: POST /budget with end_date creates series with that end_date', async () => {
  const r = await call('POST', '/', { body: { title: 'sub', amount: -20, category: 'food', subcategory: 'groceries', date: '2099-05-01', is_recurring: true, recurrence_interval: 'monthly', end_date: '2099-12-31' } });
  assert.equal(r.status, 201, 'created');
  const row = db.prepare('SELECT end_date FROM budget_series WHERE anchor_id = ?').get(r.body.data.id);
  assert.equal(row?.end_date, '2099-12-31', 'end_date stored in budget_series');
});

test('#1742: PUT /:id/series with end_date = "" clears it', async () => {
  const pid = insertEntry({ title: 'sub5', amount: -30, category: 'subscriptions', date: '2099-03-01', is_recurring: 1 });
  db.prepare('UPDATE budget_series SET end_date = ? WHERE anchor_id = ?').run('2099-12-01', pid);
  const r = await call('PUT', `/${pid}/series`, { body: { end_date: '' } });
  assert.equal(r.status, 200, 'ok');
  const row = db.prepare('SELECT end_date FROM budget_series WHERE anchor_id = ?').get(pid);
  assert.equal(row.end_date, null, 'cleared by empty string');
});

test('#1742: PUT /:id/series refuses end_date before start_date', async () => {
  const pid = insertEntry({ title: 'sub6', amount: -30, category: 'subscriptions', date: '2099-06-01', is_recurring: 1 });
  const r = await call('PUT', `/${pid}/series`, { body: { end_date: '2099-05-31' } });
  assert.equal(r.status, 400, 'refused');
  // Eigener Grund statt `series_start_too_early` (Review-Befund): der Dialog
  // soll am Endfeld melden, nicht am Startfeld mit einer Meldung ueber den
  // Monat der ersten Buchung, die hier gar nicht zutrifft.
  assert.equal(r.body.reason, 'series_end_before_start');
});

test('#1742: PUT /:id/series refuses a moved start_date past the stored end_date', async () => {
  const pid = insertEntry({ title: 'sub7', amount: -30, category: 'subscriptions', date: '2099-06-01', is_recurring: 1 });
  db.prepare('UPDATE budget_series SET end_date = ? WHERE anchor_id = ?').run('2099-08-01', pid);
  // kein end_date im Body - nur der Starttag wandert hinter das gespeicherte Enddatum
  const r = await call('PUT', `/${pid}/series`, { body: { start_date: '2099-09-01' } });
  assert.equal(r.status, 400, 'refused, auch ohne end_date im Body');
  assert.equal(r.body.reason, 'series_end_before_start');
});

test('#1742: POST /budget refuses end_date before start date', async () => {
  const r = await call('POST', '/', { body: { title: 'x', amount: -5, category: 'food', date: '2099-07-01', is_recurring: true, recurrence_interval: 'monthly', end_date: '2099-06-30' } });
  assert.equal(r.status, 400, 'refused');
  // Same reason as the two PUT routes (Review-Befund): end-before-start is one
  // condition across create and edit, not a plain end_date-format problem.
  assert.equal(r.body.reason, 'series_end_before_start');
});

// WARUM GET / UND GET /?q UND NICHT NUR PUT/POST: der Dialog oeffnet eine
// bestehende Serie aus der Monatsliste oder der Suche, nicht aus der
// Antwort des Anlegens/Aenderns selbst - ein Neuladen oder ein zweiter
// Haushaltsbesuch liest das gespeicherte Enddatum nur, wenn die Zeile es
// mitfuehrt (#1742-Review: "the dialog never shows a stored end date").
test('#1742: GET / (Monatsliste) liefert das gespeicherte series_end_date der Ankerzeile', async () => {
  const pid = insertEntry({ title: 'sub-list', amount: -30, category: 'subscriptions', date: '2099-08-01', is_recurring: 1 });
  db.prepare('UPDATE budget_series SET end_date = ? WHERE anchor_id = ?').run('2099-12-01', pid);
  const r = await call('GET', '/?month=2099-08');
  assert.equal(r.status, 200);
  const row = r.body.data.find((/** @type {any} */ e) => e.id === pid);
  assert.ok(row, 'Ankerzeile ist in der Liste');
  assert.equal(row.series_end_date, '2099-12-01', 'series_end_date steht an der Zeile, nicht nur in der PUT/POST-Antwort');
});

test('#1742: GET /?q (Suche) liefert das gespeicherte series_end_date der Ankerzeile', async () => {
  const pid = insertEntry({ title: 'findme-sub', amount: -30, category: 'subscriptions', date: '2099-08-02', is_recurring: 1 });
  db.prepare('UPDATE budget_series SET end_date = ? WHERE anchor_id = ?').run('2099-11-15', pid);
  const r = await call('GET', '/?q=findme-sub');
  assert.equal(r.status, 200);
  const row = r.body.data.find((/** @type {any} */ e) => e.id === pid);
  assert.ok(row, 'Ankerzeile ist im Suchtreffer');
  assert.equal(row.series_end_date, '2099-11-15', 'series_end_date steht auch im Suchtreffer');
});

// WARUM EIGENE TESTS FUER DIESEN WEG: wird eine Einzelbuchung ueber PUT
// /budget/:id zur Serie (is_recurring 0 -> 1), legt der v228-Trigger die
// Definition an, ohne end_date zu kennen - die Spalte gibt es nur an
// budget_series. Ohne den Code, der es nachtraeglich setzt, ginge ein
// end_date im selben Request unbemerkt verloren (#1742-Review).
test('#1742: PUT /:id, das eine Einzelbuchung zur Serie macht, speichert end_date', async () => {
  const id = insertEntry({ title: 'to-series', amount: -15, category: 'subscriptions', date: '2099-09-01' });
  const r = await call('PUT', `/${id}`, { body: { is_recurring: 1, end_date: '2099-12-01' } });
  assert.equal(r.status, 200, 'ok');
  assert.equal(r.body.data.series_end_date, '2099-12-01', 'end_date in der Antwort');
  const row = db.prepare('SELECT end_date FROM budget_series WHERE anchor_id = ?').get(id);
  assert.equal(row.end_date, '2099-12-01', 'end_date in budget_series gespeichert');
});

test('#1742: PUT /:id, das eine Einzelbuchung zur Serie macht, lehnt end_date vor dem Ankertag ab', async () => {
  const id = insertEntry({ title: 'to-series-early', amount: -15, category: 'subscriptions', date: '2099-09-01' });
  const r = await call('PUT', `/${id}`, { body: { is_recurring: 1, end_date: '2099-08-01' } });
  assert.equal(r.status, 400, 'abgelehnt');
  assert.equal(r.body.reason, 'series_end_before_start');
  const row = db.prepare('SELECT is_recurring FROM budget_entries WHERE id = ?').get(id);
  assert.equal(row.is_recurring, 0, 'die Buchung wurde nicht zur Serie, der Request wurde komplett abgelehnt');
});

// ── #1742: das Enddatum wirkt auf jedem Weg gleich ─────────────────────────

/**
 * Eine Serie samt Vorkommen; ihre Definition legt der v228-Trigger an.
 * @param {string} title
 * @param {string} start
 * @param {string[]} dates
 */
function insertSeries(title, start, dates) {
  const values = { title, amount: -40, category: 'subscriptions' };
  const anchor = insertEntry({ ...values, date: start, is_recurring: 1, recurrence_interval: 'monthly' });
  for (const date of dates) insertEntry({ ...values, date, recurrence_parent_id: anchor });
  return anchor;
}
const occurrenceDates = (/** @type {any} */ anchor) => db.prepare(
  'SELECT date FROM budget_entries WHERE recurrence_parent_id = ? ORDER BY date').all(anchor).map((/** @type {any} */ r) => r.date);
const storedEnd = (/** @type {any} */ anchor) => db.prepare('SELECT end_date FROM budget_series WHERE anchor_id = ?').get(anchor)?.end_date;

test('#1742: PUT /:id an der ersten Buchung einer laufenden Serie setzt, raeumt auf und loescht das Enddatum', async () => {
  const anchor = insertSeries('this-only', '2090-01-01', ['2090-02-01', '2090-03-01', '2090-04-01']);
  let r = await call('PUT', `/${anchor}`, { body: { is_recurring: 1, end_date: '2090-03-01' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.series_end_date, '2090-03-01');
  assert.equal(storedEnd(anchor), '2090-03-01');
  assert.deepEqual(occurrenceDates(anchor), ['2090-02-01', '2090-03-01'], 'der Tag des Endes zaehlt noch mit');

  r = await call('PUT', `/${anchor}`, { body: { title: 'renamed' } });
  assert.equal(storedEnd(anchor), '2090-03-01', 'ohne end_date bleibt das gespeicherte');
  r = await call('PUT', `/${anchor}`, { body: { end_date: null } });
  assert.equal(r.status, 200);
  assert.equal(storedEnd(anchor), null, 'null loescht es');
});

test('#1742: PUT /:id misst das Ende einer laufenden Serie an ihrem Starttag, nicht am Datum der Buchung', async () => {
  const anchor = insertSeries('moved-entry', '2090-01-01', []);
  let r = await call('PUT', `/${anchor}`, { body: { end_date: '2089-12-31' } });
  assert.deepEqual([r.status, r.body.reason], [400, 'series_end_before_start']);
  r = await call('PUT', `/${anchor}`, { body: { date: '2090-01-20', end_date: '2090-01-10' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(storedEnd(anchor), '2090-01-10');
});

test('#1742: ein Ende am Starttag selbst ist erlaubt, auf allen drei Wegen', async () => {
  const day = '2090-05-01';
  let r = await call('POST', '/', { body: { title: 'one-day', amount: -5, category: 'food', subcategory: 'groceries', date: day, is_recurring: true, recurrence_interval: 'monthly', end_date: day } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  r = await call('PUT', `/${insertSeries('one-day-series', day, [])}/series`, { body: { end_date: day } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await call('PUT', `/${insertEntry({ title: 'one-day-single', amount: -5, category: 'subscriptions', date: day })}`, { body: { is_recurring: 1, end_date: day } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

test('#1742: heute zaehlt beim Aufraeumen als kuenftig', async () => {
  const today = todayKeyOf1546();
  const anchor = insertSeries('ends-before-today', '2020-01-01', [today]);
  const r = await call('PUT', `/${anchor}/series`, { body: { end_date: '2020-02-01' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(occurrenceDates(anchor), [], 'das heutige Vorkommen nach dem Ende faellt weg');
});

// Schritt 0 friert die Vergangenheit ein, bevor das Raster wechselt. Liest er
// dabei noch das alte Ende, entstehen gebuchte Vorkommen NACH dem neuen, und
// das Aufraeumen laesst sie stehen, weil sie vor heute liegen.
for (const [route, path] of [['PUT /:id/series', '/series'], ['PUT /:id', '']]) {
  test(`#1742: ${route} mit Ende in der Vergangenheit UND neuem Rhythmus bucht nichts nach dem Ende`, async () => {
    const anchor = insertSeries(`freeze${path}`, '2024-01-01', []);
    const r = await call('PUT', `/${anchor}${path}`, { body: { end_date: '2024-03-15', recurrence_interval: 'yearly' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(occurrenceDates(anchor), ['2024-02-01', '2024-03-01']);
  });
}

test('#1742: eine wieder eingeschaltete Serie raeumt alte Vorkommen nach dem Ende auf', async () => {
  const anchor = insertSeries('restart', '2090-01-01', ['2090-02-01', '2090-03-01']);
  await call('PUT', `/${anchor}`, { body: { is_recurring: 0 } });
  assert.equal(storedEnd(anchor), undefined, 'ohne Serie keine Definition');
  const r = await call('PUT', `/${anchor}`, { body: { is_recurring: 1, end_date: '2090-02-10' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(occurrenceDates(anchor), ['2090-02-01']);
});

test('#1742: wird das Ende verlaengert, entstehen die weggefallenen Vorkommen wieder', async () => {
  const anchor = insertSeries('extended', '2090-01-01', ['2090-02-01', '2090-03-01']);
  await call('PUT', `/${anchor}/series`, { body: { end_date: '2090-02-01' } });
  assert.deepEqual(occurrenceDates(anchor), ['2090-02-01']);
  await call('GET', '/?month=2090-03');
  assert.deepEqual(occurrenceDates(anchor), ['2090-02-01'], 'nach dem Ende entsteht nichts');
  await call('PUT', `/${anchor}/series`, { body: { end_date: '2090-03-01' } });
  await call('GET', '/?month=2090-03');
  assert.deepEqual(occurrenceDates(anchor), ['2090-02-01', '2090-03-01']);
});

// "Confirmed entries must never be removed" (#1742): in einer Serie mit
// Bestaetigung steht hinter einer Zeile ohne is_pending eine echte Zahlung.
for (const [route, path] of [['PUT /:id/series', '/series'], ['PUT /:id', '']]) {
  test(`#1742: ${route}: nach dem Ende geht das offene Vorkommen, das bestaetigte bleibt; spaeter fuellt sich die Luecke ohne Doppel`, async () => {
    const anchor = insertSeries(`confirmed${path}`, '2090-01-01', []);
    await call('PUT', `/${anchor}/series`, { body: { recurrence_confirm: 1 } });
    for (const month of ['2090-02', '2090-03', '2090-04']) await call('GET', `/?month=${month}`);
    assert.deepEqual(occurrenceDates(anchor), ['2090-02-01', '2090-03-01', '2090-04-01'], 'Vorbedingung');
    const idOn = (/** @type {string} */ date) => db.prepare('SELECT id FROM budget_entries WHERE recurrence_parent_id = ? AND date = ?').get(anchor, date).id;
    const confirmed = idOn('2090-03-01');
    assert.equal((await call('PATCH', `/${confirmed}/confirm`, { body: { amount: 41 } })).status, 200);

    let r = await call('PUT', `/${anchor}${path}`, { body: { end_date: '2090-02-15' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(occurrenceDates(anchor), ['2090-02-01', '2090-03-01'], 'offen im April weg, bestaetigt im Maerz da');

    r = await call('PUT', `/${anchor}${path}`, { body: { end_date: '2090-04-30' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    for (const month of ['2090-02', '2090-03', '2090-04', '2090-05']) await call('GET', `/?month=${month}`);
    assert.deepEqual(occurrenceDates(anchor), ['2090-02-01', '2090-03-01', '2090-04-01']);
    const kept = db.prepare('SELECT id, amount, is_pending FROM budget_entries WHERE id = ?').get(confirmed);
    assert.deepEqual({ .../** @type {any} */ (kept) }, { id: confirmed, amount: -41, is_pending: 0 }, 'dieselbe Zeile, mit ihrem bestaetigten Betrag');
  });
}

const occurrences = (/** @type {any} */ anchor) => db.prepare(
  'SELECT date, amount, is_pending FROM budget_entries WHERE recurrence_parent_id = ? ORDER BY date').all(anchor)
  .map((/** @type {any} */ r) => `${r.date} ${r.amount} ${r.is_pending ? 'offen' : 'gebucht'}`);
/**
 * Eine Serie mit Bestaetigung, Februar bestaetigt, Maerz offen.
 * @param {string} title
 */
async function confirmedSeries(title) {
  const anchor = insertSeries(title, '2090-01-01', []);
  await call('PUT', `/${anchor}/series`, { body: { recurrence_confirm: 1 } });
  for (const month of ['2090-02', '2090-03']) await call('GET', `/?month=${month}`);
  const february = db.prepare("SELECT id FROM budget_entries WHERE recurrence_parent_id = ? AND date = '2090-02-01'").get(anchor).id;
  await call('PATCH', `/${february}/confirm`, { body: { amount: 41 } });
  assert.deepEqual(occurrences(anchor), ['2090-02-01 -41 gebucht', '2090-03-01 -40 offen'], 'Vorbedingung');
  return { anchor, february };
}

test('#1742: Bestaetigung ueber "nur dieser Eintrag" einschalten stellt erzeugte Vorkommen auf offen, statt sie als bestaetigt zu lesen', async () => {
  const anchor = insertSeries('confirm-on', '2090-01-01', ['2090-02-01', '2090-03-01']);
  let r = await call('PUT', `/${anchor}`, { body: { recurrence_confirm: 1 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(occurrences(anchor), ['2090-02-01 -40 offen', '2090-03-01 -40 offen']);
  r = await call('PUT', `/${anchor}/series`, { body: { amount: -50, end_date: '2090-02-10' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(occurrences(anchor), ['2090-02-01 -50 offen']);
});

for (const [route, path] of [['PUT /:id/series', '/series'], ['PUT /:id', '']]) {
  test(`#1742: ${route}: Bestaetigung aus und Ende in EINER Anfrage laesst das bestaetigte Vorkommen stehen`, async () => {
    const { anchor } = await confirmedSeries(`confirm-off${path}`);
    const r = await call('PUT', `/${anchor}${path}`, { body: { recurrence_confirm: 0, end_date: '2090-01-15' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(occurrences(anchor), ['2090-02-01 -41 gebucht']);
  });

  test(`#1742: ${route}: Bestaetigung aus bucht das offene Vorkommen, das bestaetigte behaelt seinen Betrag`, async () => {
    const { anchor } = await confirmedSeries(`confirm-off-only${path}`);
    const r = await call('PUT', `/${anchor}${path}`, { body: { recurrence_confirm: 0 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(occurrences(anchor), ['2090-02-01 -41 gebucht', '2090-03-01 -40 gebucht']);
  });
}

test('#1742: neue Zustaendige der Serie erreichen das offene, nicht das bestaetigte Vorkommen', async () => {
  const { anchor, february } = await confirmedSeries('confirm-responsible');
  const r = await call('PUT', `/${anchor}/series`, { body: { responsible_user_ids: [A], recurrence_confirm: 0 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const march = db.prepare("SELECT id FROM budget_entries WHERE recurrence_parent_id = ? AND date = '2090-03-01'").get(anchor).id;
  const responsible = (/** @type {any} */ id) => db.prepare('SELECT user_id FROM budget_entry_responsibles WHERE entry_id = ?').all(id).length;
  assert.deepEqual([responsible(february), responsible(march)], [0, 1]);
});

test('#1742: ein unveraendert mitgeschicktes Ende raeumt nicht erneut auf', async () => {
  const anchor = insertSeries('same-end', '2090-01-01', ['2090-02-01']);
  await call('PUT', `/${anchor}`, { body: { end_date: '2090-02-28' } });
  // Das letzte Vorkommen wurde einzeln hinter das Ende verschoben.
  db.prepare("UPDATE budget_entries SET date = '2090-03-02' WHERE recurrence_parent_id = ?").run(anchor);
  await call('PUT', `/${anchor}`, { body: { title: 'neu', end_date: '2090-02-28' } });
  assert.deepEqual(occurrenceDates(anchor), ['2090-03-02']);
});

test('#1742: ein Ende an einer beendeten Serie aendert nichts; ueber den Serien-PUT neu gestartet greift es', async () => {
  const anchor = insertSeries('ended', '2090-01-01', ['2090-02-01', '2090-03-01']);
  db.prepare('UPDATE budget_entries SET is_recurring = 0 WHERE id = ?').run(anchor);
  assert.equal(storedEnd(anchor), undefined, 'Vorbedingung: keine Definition');
  const occurrence = db.prepare('SELECT id FROM budget_entries WHERE recurrence_parent_id = ?').get(anchor).id;
  let r = await call('PUT', `/${occurrence}/series`, { body: { end_date: '2090-02-10' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(occurrenceDates(anchor), ['2090-02-01', '2090-03-01']);
  r = await call('PUT', `/${occurrence}/series`, { body: { is_recurring: 1, end_date: '2090-02-10' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(storedEnd(anchor), '2090-02-10');
  for (const month of ['2090-02', '2090-03']) await call('GET', `/?month=${month}`);
  assert.deepEqual(occurrenceDates(anchor), ['2090-02-01']);
});

test('#1742: an einer Einzelbuchung hat ein Enddatum keine Bedeutung und lehnt nichts ab', async () => {
  const r = await call('POST', '/', { body: { title: 'single', amount: -5, category: 'food', subcategory: 'groceries', date: '2090-01-10', end_date: '2090-01-01' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
});

test('#1742: ein Enddatum falscher Gestalt scheitert auf jedem Weg am Schema mit eigenem Grund', async () => {
  const anchor = insertSeries('bad-end', '2090-01-01', []);
  for (const [method, path, extra] of [['PUT', `/${anchor}/series`, {}], ['PUT', `/${anchor}`, {}],
    ['POST', '/', { title: 'x', amount: -5, category: 'food', date: '2090-01-01' }]]) {
    const r = await call(method, path, { body: { .../** @type {any} */ (extra), end_date: '31.12.2090' } });
    assert.deepEqual([r.status, r.body.reason, r.body.fields?.[0]?.path], [400, 'entry_end_date_invalid', 'body/end_date'], `${method} ${path}`);
  }
});

// #3556: ein vergangenes Enddatum geloescht oder nach hinten verschoben
// liess die Monate der Pause als nie geoeffnet stehen; der naechste Aufruf
// legte dort rueckwirkend Vorkommen an und aenderte geschlossene Monate.
// Woechentlich seit 98 Tagen, zu Ende vor 42, kein Monat je geoeffnet. Tage
// relativ zu heute: heute ist ein Faelligkeitstag, an jedem Tag des Laufs. Der
// Monat der ersten Buchung liegt vor dem gemessenen Zeitraum.
const DUE_BEFORE_THE_END = [-63, -56, -49, -42];
const endedLongAgo = (/** @type {string} */ title) => {
  const anchor = seriesSince(title, dayFromNow(-98), 'weekly');
  db.prepare('UPDATE budget_series SET end_date = ? WHERE anchor_id = ?').run(dayFromNow(-42), anchor);
  return anchor;
};
for (const path of ['/series', '']) {
  test(`#3556: PUT /:id${path}: ein geloeschtes vergangenes Enddatum fuellt die Pause nicht nach, ab heute geht es weiter`, async () => {
    const anchor = endedLongAgo(`cleared end${path}`);
    await seriesPut(anchor, { end_date: null }, path);
    assert.deepEqual(await datesBetween(anchor, dayFromNow(-66), dayFromNow(7)), [...DUE_BEFORE_THE_END, 0, 7].map(dayFromNow));
  });

  test(`#3556: PUT /:id${path}: ein neues, auch schon vergangenes Enddatum bucht nichts nach, selbst am neuen Ende nicht`, async () => {
    const anchor = endedLongAgo(`moved end${path}`);
    await seriesPut(anchor, { end_date: dayFromNow(-14) }, path);
    assert.deepEqual(await datesBetween(anchor, dayFromNow(-66), dayFromNow(7)), DUE_BEFORE_THE_END.map(dayFromNow));
  });

  test(`#3556: PUT /:id${path}: auch mit einem neuen Rhythmus bleibt die Pause leer`, async () => {
    const anchor = endedLongAgo(`cleared end, new rhythm${path}`);
    await seriesPut(anchor, { end_date: null, recurrence_interval: 'monthly' }, path);
    assert.deepEqual(await datesBetween(anchor, dayFromNow(-66), dayFromNow(-1)), DUE_BEFORE_THE_END.map(dayFromNow));
  });
}

// ── #3489: eine bestaetigte Buchung geht nie verloren und verdoppelt sich nie ─

const occurrenceOn = (/** @type {any} */ anchor, /** @type {string} */ date) => db.prepare(
  'SELECT id FROM budget_entries WHERE recurrence_parent_id = ? AND date = ?').get(anchor, date).id;
const openMonths = async (/** @type {string[]} */ ...months) => { for (const month of months) await call('GET', `/?month=${month}`); };
const confirmedAt = (/** @type {any} */ id) => db.prepare('SELECT confirmed_at FROM budget_entries WHERE id = ?').get(id).confirmed_at;

test('#3489: mit anderem Datum bestaetigt gilt der Faelligkeitstag als erledigt', async () => {
  for (const [date, label] of [['2090-02-04', 'spaeter'], ['2090-01-30', 'frueher']]) {
    const anchor = insertSeries(`moved ${label}`, '2090-01-01', []);
    await call('PUT', `/${anchor}/series`, { body: { recurrence_confirm: 1 } });
    await openMonths('2090-02');
    const r = await call('PATCH', `/${occurrenceOn(anchor, '2090-02-01')}/confirm`, { body: { date } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await openMonths('2090-01', '2090-02', '2090-03');
    assert.deepEqual(occurrences(anchor), [`${date} -40 gebucht`, '2090-03-01 -40 offen'], label);
  }
});

test('#3489: eine offene Buchung auf einen anderen Tag gelegt entsteht am alten nicht noch einmal', async () => {
  const anchor = insertSeries('moved open', '2090-01-01', []);
  await openMonths('2090-02');
  const r = await call('PUT', `/${occurrenceOn(anchor, '2090-02-01')}`, { body: { date: '2090-02-04' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await openMonths('2090-02');
  assert.deepEqual(occurrences(anchor), ['2090-02-04 -40 gebucht']);
});

test('#3489: das Bestaetigen setzt das Merkmal, wieder auf offen stellen nimmt es zurueck, eine Einzelbuchung bekommt es auch', async () => {
  const { anchor, february } = await confirmedSeries('mark');
  assert.match(confirmedAt(february), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  const march = occurrenceOn(anchor, '2090-03-01');
  assert.equal(confirmedAt(march), null);
  await call('PUT', `/${march}`, { body: { is_pending: 0 } });
  assert.ok(confirmedAt(march), 'von Hand auf gebucht gestellt ist bestaetigt');
  const until = () => db.prepare('SELECT covers_until FROM budget_entries WHERE id = ?').get(march).covers_until;
  assert.equal(until(), '2090-04-01');
  await call('PUT', `/${march}`, { body: { title: 'x' } });
  assert.ok(confirmedAt(march), 'eine andere Aenderung laesst es stehen');
  await call('PUT', `/${march}`, { body: { is_pending: 1 } });
  assert.deepEqual([confirmedAt(march), until()], [null, null]);
  const single = insertEntry({ date: '2090-01-05', is_pending: 1 });
  await call('PATCH', `/${single}/confirm`, { body: {} });
  assert.ok(confirmedAt(single));
});

for (const [route, path] of [['PUT /:id/series', '/series'], ['PUT /:id', '']]) {
  test(`#3489: ${route}: monatlich zu woechentlich beginnt nach dem Zeitraum der bestaetigten Buchung`, async () => {
    const { anchor, february } = await confirmedSeries(`to-weekly${path}`);
    const r = await call('PUT', `/${anchor}${path}`, { body: { recurrence_interval: 'weekly' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await openMonths('2090-02', '2090-03');
    // 1.1.2090 ist ein Sonntag: das neue Raster faellt auf Sonntage, ab 1. Maerz.
    assert.deepEqual(occurrences(anchor), ['2090-02-01 -41 gebucht', '2090-03-05 -40 offen', '2090-03-12 -40 offen',
      '2090-03-19 -40 offen', '2090-03-26 -40 offen']);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM budget_entries WHERE id = ? AND amount = -41').get(february).n, 1);
  });

  test(`#3489: ${route}: woechentlich zu monatlich, Betrag und Datum der bestaetigten bleiben`, async () => {
    const anchor = insertSeries(`to-monthly${path}`, '2090-01-01', []);
    await call('PUT', `/${anchor}/series`, { body: { recurrence_confirm: 1, recurrence_interval: 'weekly' } });
    await openMonths('2090-02');
    const id = occurrenceOn(anchor, '2090-02-12');
    await call('PATCH', `/${id}/confirm`, { body: { amount: 44, date: '2090-02-14' } });
    const r = await call('PUT', `/${anchor}${path}`, { body: { recurrence_interval: 'monthly' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await openMonths('2090-02', '2090-03', '2090-04');
    const rows = occurrences(anchor).filter((/** @type {string} */ row) => row >= '2090-02');
    assert.deepEqual(rows, ['2090-02-05 -40 offen', '2090-02-14 -44 gebucht', '2090-03-01 -40 offen', '2090-04-01 -40 offen'],
      'die offene davor bleibt im alten Rhythmus, danach gilt der neue');
  });

  test(`#3489: ${route}: ohne bestaetigte Buchung ab heute gilt der neue Rhythmus ab heute`, async () => {
    const anchor = insertSeries(`none-confirmed${path}`, '2090-01-01', []);
    await call('PUT', `/${anchor}/series`, { body: { recurrence_confirm: 1 } });
    await openMonths('2090-02', '2090-03');
    const r = await call('PUT', `/${anchor}${path}`, { body: { recurrence_interval: 'yearly' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await openMonths('2090-02', '2090-03');
    assert.deepEqual(occurrences(anchor), []);
    assert.equal(db.prepare('SELECT grid_from FROM budget_series WHERE anchor_id = ?').get(anchor).grid_from, todayKeyOf1546());
  });

  test(`#3489: ${route}: Bestaetigung aus, spaeter ein Ende: die bestaetigte bleibt`, async () => {
    const { anchor } = await confirmedSeries(`off-then-end${path}`);
    await call('PUT', `/${anchor}${path}`, { body: { recurrence_confirm: 0 } });
    const r = await call('PUT', `/${anchor}${path}`, { body: { end_date: '2090-01-15' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(occurrences(anchor), ['2090-02-01 -41 gebucht']);
  });
}

test('#3489: vor dem Faelligkeitstag bestaetigt deckt die Buchung trotzdem ihren Zeitraum ab', async () => {
  const anchor = insertSeries('early', '2090-01-01', []);
  await call('PUT', `/${anchor}/series`, { body: { recurrence_confirm: 1 } });
  await openMonths('2090-02');
  await call('PATCH', `/${occurrenceOn(anchor, '2090-02-01')}/confirm`, { body: { date: '2090-01-30' } });
  await call('PUT', `/${anchor}/series`, { body: { recurrence_interval: 'weekly' } });
  await openMonths('2090-02', '2090-03');
  assert.deepEqual(occurrences(anchor).slice(0, 2), ['2090-01-30 -40 gebucht', '2090-03-05 -40 offen'],
    'der uebersprungene 1. Februar ist kein Beginn des neuen Rhythmus');
});

test('#3489: Bestaetigung aus und wieder ein: die bestaetigte Buchung bleibt gebucht', async () => {
  for (const path of ['', '/series']) {
    const { anchor } = await confirmedSeries(`off-on${path}`);
    await call('PUT', `/${anchor}${path}`, { body: { recurrence_confirm: 0 } });
    await call('PUT', `/${anchor}${path}`, { body: { recurrence_confirm: 1 } });
    assert.deepEqual(occurrences(anchor), ['2090-02-01 -41 gebucht', '2090-03-01 -40 offen'], path);
  }
});

test('#3489: neuer Rhythmus und neuer Betrag zusammen: der Betrag gilt dem neuen Rhythmus, was noch vom alten offen ist, behaelt seinen', async () => {
  const anchor = insertSeries('rhythm-and-value', '2090-01-01', []);
  await call('PUT', `/${anchor}/series`, { body: { recurrence_confirm: 1 } });
  await openMonths('2090-02', '2090-03');
  await call('PATCH', `/${occurrenceOn(anchor, '2090-03-01')}/confirm`, { body: { amount: 41 } });
  const r = await call('PUT', `/${anchor}/series`, { body: { recurrence_interval: 'yearly', amount: -50 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(occurrences(anchor), ['2090-02-01 -40 offen', '2090-03-01 -41 gebucht']);
});

const seriesPut = async (/** @type {any} */ id, /** @type {Record<string, unknown>} */ body, path = '/series') => {
  const r = await call('PUT', `/${id}${path}`, { body });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};
const waitingSeries = async (/** @type {string} */ title, /** @type {string[]} */ ...months) => {
  const anchor = insertSeries(title, '2090-01-01', []);
  await seriesPut(anchor, { recurrence_confirm: 1 });
  await openMonths(...months);
  return anchor;
};
const datesOf = (/** @type {any} */ anchor) => occurrences(anchor).map((/** @type {string} */ row) => row.slice(0, 10));

for (const path of ['/series', '']) {
  test(`#3489: PUT /:id${path}: auch die zweite Rhythmusaenderung laesst den bestaetigten Zeitraum frei`, async () => {
    const anchor = await waitingSeries(`twice${path}`, '2090-03');
    await call('PATCH', `/${occurrenceOn(anchor, '2090-03-01')}/confirm`, { body: {} });
    await seriesPut(anchor, { recurrence_interval: 'weekly' }, path);
    await seriesPut(anchor, { recurrence_interval_count: 2 }, path);
    await openMonths('2090-03', '2090-04');
    assert.deepEqual(datesOf(anchor).filter((/** @type {string} */ d) => d >= '2090-03'), ['2090-03-01', '2090-04-09', '2090-04-23']);
  });
}

test('#3489: eine verlegte offene Buchung behaelt beim neuen Rhythmus ihr Datum; mit einem Ende davor faellt sie weg', async () => {
  const rhythm = insertSeries('moved then rhythm', '2090-01-01', []);
  await openMonths('2090-03');
  await call('PUT', `/${occurrenceOn(rhythm, '2090-03-01')}`, { body: { date: '2090-03-04' } });
  await seriesPut(rhythm, { recurrence_interval_count: 2 });
  await openMonths('2090-03', '2090-05');
  assert.deepEqual(datesOf(rhythm).filter((/** @type {string} */ d) => d >= '2090-03'), ['2090-03-04', '2090-05-01']);

  const end = insertSeries('moved then end', '2090-01-01', []);
  await openMonths('2090-03');
  await call('PUT', `/${occurrenceOn(end, '2090-03-01')}`, { body: { date: '2090-03-04' } });
  await seriesPut(end, { end_date: '2090-02-15' });
  await seriesPut(end, { end_date: null });
  await openMonths('2090-03');
  assert.deepEqual(datesOf(end), ['2090-03-01']);
});

test('#3489: eine geloeschte verlegte Buchung kommt an ihrem Faelligkeitstag nicht wieder', async () => {
  const anchor = insertSeries('moved then deleted', '2090-01-01', []);
  await openMonths('2090-03');
  const id = occurrenceOn(anchor, '2090-03-01');
  await call('PUT', `/${id}`, { body: { date: '2090-03-04' } });
  await call('PUT', `/${id}`, { body: { date: '2090-03-06' } });
  assert.equal((await call('DELETE', `/${id}`)).status, 204);
  await openMonths('2090-03');
  assert.deepEqual(occurrences(anchor), []);
});

test('#3489: gezaehlt wird der Faelligkeitstag, nicht der Zahltag - auch weit entfernt', async () => {
  for (const paid of ['2090-01-20', '2290-03-01']) {
    const anchor = await waitingSeries(`paid ${paid}`, '2090-03');
    await call('PATCH', `/${occurrenceOn(anchor, '2090-03-01')}/confirm`, { body: { date: paid } });
    await seriesPut(anchor, { recurrence_interval: 'weekly' });
    await openMonths('2090-03', '2090-04');
    assert.equal(db.prepare('SELECT grid_from FROM budget_series WHERE anchor_id = ?').get(anchor).grid_from, '2090-04-01');
    assert.deepEqual(datesOf(anchor).filter((/** @type {string} */ d) => d >= '2090-02-02'),
      ['2090-04-02', '2090-04-09', '2090-04-16', '2090-04-23', '2090-04-30', ...(paid > '2100' ? [paid] : [])]);
  }
});

test('#3489: die letzte von mehreren bestaetigten zaehlt, und ein nie geoeffneter Monat davor entsteht im alten Rhythmus', async () => {
  for (const path of ['/series', '']) {
    const anchor = await waitingSeries(`several${path}`, '2090-02', '2090-04');
    for (const day of ['2090-02-01', '2090-04-01']) await call('PATCH', `/${occurrenceOn(anchor, day)}/confirm`, { body: {} });
    await seriesPut(anchor, { recurrence_interval: 'weekly' }, path);
    await openMonths('2090-03', '2090-04', '2090-05');
    assert.deepEqual(datesOf(anchor).filter((/** @type {string} */ d) => d >= '2090-02' && d < '2090-05-15'),
      ['2090-02-01', '2090-03-01', '2090-04-01', '2090-05-07', '2090-05-14'], path);
  }
});

test('#3489: neuer Rhythmus und neues Ende in einer Anfrage, die bestaetigte liegt danach', async () => {
  const anchor = await waitingSeries('rhythm-and-end', '2090-02', '2090-03');
  await call('PATCH', `/${occurrenceOn(anchor, '2090-03-01')}/confirm`, { body: {} });
  await seriesPut(anchor, { recurrence_interval: 'weekly', end_date: '2090-02-15' });
  await openMonths('2090-02', '2090-03', '2090-04');
  assert.deepEqual(datesOf(anchor).filter((/** @type {string} */ d) => d >= '2090-02'), ['2090-02-01', '2090-03-01']);
});

test('#3489: nur der Tag wird verlegt: je Monat oder Woche bleibt es bei einer Buchung', async () => {
  // Monatlich, Starttag Mitte des Monats; der 15. Maerz ist bestaetigt.
  for (const [start, expected] of [['2090-01-01', '2090-04-01'], ['2090-01-20', '2090-04-20']]) {
    const anchor = insertSeries(`day ${start}`, '2090-01-15', []);
    await seriesPut(anchor, { recurrence_confirm: 1 });
    await openMonths('2090-03');
    await call('PATCH', `/${occurrenceOn(anchor, '2090-03-15')}/confirm`, { body: {} });
    await seriesPut(anchor, { start_date: start });
    await openMonths('2090-03', '2090-04');
    assert.deepEqual(datesOf(anchor).filter((/** @type {string} */ d) => d >= '2090-03'), ['2090-03-15', expected]);
  }
  // Woechentlich sonntags (5.3.2090) auf donnerstags: die Woche vom 6.3. bekommt ihren Donnerstag.
  const weekly = insertSeries('weekday', '2090-01-01', []);
  await seriesPut(weekly, { recurrence_confirm: 1, recurrence_interval: 'weekly' });
  await openMonths('2090-03');
  await call('PATCH', `/${occurrenceOn(weekly, '2090-03-05')}/confirm`, { body: {} });
  await seriesPut(weekly, { start_date: '2090-01-05' });
  await openMonths('2090-03');
  assert.deepEqual(datesOf(weekly).filter((/** @type {string} */ d) => d >= '2090-03' && d < '2090-03-20'), ['2090-03-05', '2090-03-09', '2090-03-16']);
});

test('#3489: Glaettung an oder aus: die offene Buchung vor dem Wechsel behaelt ihren Betrag', async () => {
  const anchor = insertSeries('smoothing', '2090-01-01', []);
  await seriesPut(anchor, { recurrence_confirm: 1, recurrence_interval: 'yearly', recurrence_virtual: 1, amount: -1200 });
  await openMonths('2090-02', '2090-03');
  await call('PATCH', `/${occurrenceOn(anchor, '2090-03-01')}/confirm`, { body: {} });
  await seriesPut(anchor, { recurrence_virtual: 0, amount: -1200 });
  await openMonths('2090-02', '2090-03', '2090-04');
  assert.deepEqual(occurrences(anchor).filter((/** @type {string} */ row) => row >= '2090-02' && row < '2090-05'),
    ['2090-02-01 -100 offen', '2090-03-01 -100 gebucht']);
});

test('#3489: beendet und mit anderem Rhythmus neu begonnen: der bestaetigte Zeitraum bleibt frei', async () => {
  for (const path of ['', '/series']) {
    const anchor = await waitingSeries(`restart${path}`, '2090-03');
    await call('PATCH', `/${occurrenceOn(anchor, '2090-03-01')}/confirm`, { body: {} });
    await seriesPut(anchor, { is_recurring: 0 }, '');
    // Die Serienroute findet eine beendete Serie nur ueber eines ihrer Vorkommen.
    await seriesPut(path ? occurrenceOn(anchor, '2090-03-01') : anchor, { is_recurring: 1, recurrence_interval: 'weekly' }, path);
    await openMonths('2090-03', '2090-04');
    assert.deepEqual(datesOf(anchor).filter((/** @type {string} */ d) => d >= '2090-03' && d < '2090-04-15'),
      ['2090-03-01', '2090-04-02', '2090-04-09'], path || 'PUT /:id');
  }
});

/** Tag relativ zu heute, wie ihn die Route sieht. */
const dayFromToday = (/** @type {number} */ days) => {
  const day = new Date(`${todayKeyOf1546()}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return `${day.getUTCFullYear()}-${String(day.getUTCMonth() + 1).padStart(2, '0')}-${String(day.getUTCDate()).padStart(2, '0')}`;
};
const gridFromOf = (/** @type {any} */ anchor) => db.prepare('SELECT grid_from FROM budget_series WHERE anchor_id = ?').get(anchor).grid_from;

test('#3489: die Grenze heute: was der letzte Faelligkeitstag und der Zahltag je bewirken', async () => {
  // [faellig, bezahlt, erwarteter Beginn] in Tagen ab heute; die Serie laeuft woechentlich.
  for (const [due, paid, expected] of [
    [-1, -1, 0], // beides vorbei: wie bisher ab heute
    [1, -1, 8], // im Voraus bezahlt: deckt die Woche ab morgen
    [-1, 2, 6], // verspaetet bezahlt: deckt die laufende Woche
    [-29, 2, 0], // lange verspaetet: ihr Zeitraum ist vorbei
  ]) {
    const anchor = insertSeries(`today ${due} ${paid}`, dayFromToday(due - 70), []);
    await seriesPut(anchor, { recurrence_confirm: 1, recurrence_interval: 'weekly' });
    db.prepare('UPDATE budget_series SET grid_from = NULL WHERE anchor_id = ?').run(anchor);
    await openMonths(dayFromToday(due).slice(0, 7));
    await call('PATCH', `/${occurrenceOn(anchor, dayFromToday(due))}/confirm`, { body: { date: dayFromToday(paid) } });
    await seriesPut(anchor, { recurrence_interval_count: 2 });
    assert.equal(gridFromOf(anchor), dayFromToday(expected), `faellig ${due}, bezahlt ${paid}`);
  }
});

test('#3489: eine gestern faellige, auf uebermorgen verlegte Buchung ueberlebt den neuen Rhythmus', async () => {
  const anchor = insertSeries('moved over today', dayFromToday(-71), []);
  await seriesPut(anchor, { recurrence_interval: 'weekly' });
  db.prepare('UPDATE budget_series SET grid_from = NULL WHERE anchor_id = ?').run(anchor);
  await openMonths(dayFromToday(-1).slice(0, 7));
  const id = occurrenceOn(anchor, dayFromToday(-1));
  await call('PUT', `/${id}`, { body: { date: dayFromToday(2) } });
  await seriesPut(anchor, { recurrence_interval_count: 2 });
  assert.equal(db.prepare('SELECT date FROM budget_entries WHERE id = ?').get(id)?.date, dayFromToday(2));
});

test('#3489: das alte Raster kommt vom Starttag der Serie, nicht vom korrigierten Datum der ersten Buchung', async () => {
  const anchor = await waitingSeries('corrected first', '2090-03');
  await call('PUT', `/${anchor}`, { body: { date: '2090-01-03' } });
  await call('PATCH', `/${occurrenceOn(anchor, '2090-03-01')}/confirm`, { body: {} });
  await seriesPut(anchor, { recurrence_interval: 'weekly' });
  assert.equal(gridFromOf(anchor), '2090-04-01');
});

test('#3489: ein schon verschobener Beginn wird nicht vorgezogen, auch wenn die bestaetigte Buchung geloescht ist', async () => {
  const anchor = await waitingSeries('floor', '2090-03');
  const march = occurrenceOn(anchor, '2090-03-01');
  await call('PATCH', `/${march}/confirm`, { body: {} });
  await seriesPut(anchor, { recurrence_interval: 'weekly' });
  await call('DELETE', `/${march}`);
  await seriesPut(anchor, { recurrence_interval_count: 2 });
  assert.equal(gridFromOf(anchor), '2090-04-01');
});

test('#3489: das Enddatum zaehlt den Faelligkeitstag einer verlegten Buchung', async () => {
  const anchor = insertSeries('end by due day', '2090-01-01', []);
  await openMonths('2090-02', '2090-03');
  await call('PUT', `/${occurrenceOn(anchor, '2090-02-01')}`, { body: { date: '2090-02-20' } });
  await call('PUT', `/${occurrenceOn(anchor, '2090-03-01')}`, { body: { date: '2090-02-10' } });
  await seriesPut(anchor, { end_date: '2090-02-15' });
  await openMonths('2090-02', '2090-03');
  assert.deepEqual(datesOf(anchor), ['2090-02-20']);
});

test('#3489: mit Bestaetigung und Ende neu begonnen: nie Bestaetigtes wartet wieder oder faellt weg', async () => {
  const anchor = insertSeries('restart waiting', '2090-01-01', []);
  await openMonths('2090-02', '2090-03');
  await seriesPut(anchor, { is_recurring: 0 }, '');
  await seriesPut(anchor, { is_recurring: 1, recurrence_confirm: 1, end_date: '2090-02-15' }, '');
  assert.deepEqual(occurrences(anchor), ['2090-02-01 -40 offen']);
});

test('#3489: auf jaehrlich und wieder zurueck: kein Monat nach dem bestaetigten faellt aus', async () => {
  for (const path of ['/series', '']) {
    const anchor = await waitingSeries(`there and back${path}`, '2090-03');
    await call('PATCH', `/${occurrenceOn(anchor, '2090-03-01')}/confirm`, { body: {} });
    await seriesPut(anchor, { recurrence_interval: 'yearly' }, path);
    await seriesPut(anchor, { recurrence_interval: 'monthly' }, path);
    await openMonths('2090-03', '2090-04', '2090-05');
    assert.deepEqual(datesOf(anchor).filter((/** @type {string} */ d) => d >= '2090-03'), ['2090-03-01', '2090-04-01', '2090-05-01'], path);
  }
});

test('#3489: neuer Rhythmus, dann ein anderer Wochentag: der bestaetigte Monat bleibt frei', async () => {
  const anchor = await waitingSeries('rhythm then weekday', '2090-03');
  await call('PATCH', `/${occurrenceOn(anchor, '2090-03-01')}/confirm`, { body: {} });
  await seriesPut(anchor, { recurrence_interval: 'weekly' });
  await seriesPut(anchor, { start_date: '2090-01-05' });
  await openMonths('2090-03', '2090-04');
  assert.deepEqual(datesOf(anchor).filter((/** @type {string} */ d) => d >= '2090-03' && d < '2090-04-10'), ['2090-03-01', '2090-04-06']);
});

test('#3489: nur der Tag wird verlegt, jaehrlich und geglaettet: keine Zahlung faellt aus', async () => {
  const yearly = insertSeries('yearly day', '2090-06-15', []);
  await seriesPut(yearly, { recurrence_confirm: 1, recurrence_interval: 'yearly' });
  // Die erste Buchung liegt hier hinter uns, sonst zoege sie mit.
  db.prepare("UPDATE budget_entries SET date = '2020-06-15' WHERE id = ?").run(yearly);
  db.prepare("UPDATE budget_series SET start_date = '2020-06-15', grid_from = NULL WHERE anchor_id = ?").run(yearly);
  await openMonths('2091-06');
  await call('PATCH', `/${occurrenceOn(yearly, '2091-06-15')}/confirm`, { body: {} });
  await seriesPut(yearly, { start_date: '2021-03-15' });
  await openMonths('2091-03', '2092-03', '2092-06');
  assert.deepEqual(datesOf(yearly).filter((/** @type {string} */ d) => d >= '2091-04'), ['2091-06-15', '2092-03-15']);

  const smooth = insertSeries('smooth day', '2090-01-15', []);
  await seriesPut(smooth, { recurrence_confirm: 1, recurrence_interval: 'weekly', recurrence_virtual: 1, amount: -10 });
  await openMonths('2090-03');
  await call('PATCH', `/${occurrenceOn(smooth, '2090-03-15')}/confirm`, { body: {} });
  await seriesPut(smooth, { start_date: '2090-01-01' });
  await openMonths('2090-03', '2090-04');
  assert.deepEqual(datesOf(smooth).filter((/** @type {string} */ d) => d >= '2090-03'), ['2090-03-15', '2090-04-01']);
});

/**
 * Die Uebergaenge eines Rasters neben einer bestaetigten Buchung (#3489).
 * `from`: der Rhythmus, in dem die Buchung entstand; `due`: ihr Faelligkeitstag;
 * `steps`: die Aenderungen danach; `next`: die ersten Faelligkeiten nach ihr.
 * Kurzform eines Rhythmus: 'monthly', 'weekly/2', 'yearly~' (~ geglaettet); ein
 * Datum als Schritt verlegt den Starttag, 'end' beendet die Serie, der Rhythmus
 * danach beginnt sie neu.
 * @type {Array<{ start?: string, from: string, due: string, steps: string[], next: string[] }>}
 */
const TRANSITIONS = [
  // Ein Wechsel: der neue Rhythmus beginnt nach dem Zeitraum der bestaetigten.
  { from: 'monthly', due: '2090-03-01', steps: ['weekly'], next: ['2090-04-02', '2090-04-09'] },
  { from: 'monthly', due: '2090-03-01', steps: ['weekly/2'], next: ['2090-04-09', '2090-04-23'] },
  { from: 'monthly', due: '2090-03-01', steps: ['monthly/2'], next: ['2090-05-01', '2090-07-01'] },
  { from: 'monthly', due: '2090-03-01', steps: ['yearly'], next: ['2091-01-01', '2092-01-01'] },
  { from: 'monthly', due: '2090-03-01', steps: ['yearly~'], next: ['2090-04-01', '2090-05-01'] },
  { from: 'monthly/3', due: '2090-04-01', steps: ['monthly'], next: ['2090-07-01', '2090-08-01'] },
  { from: 'weekly', due: '2090-03-05', steps: ['monthly'], next: ['2090-04-01', '2090-05-01'] },
  { from: 'weekly', due: '2090-03-05', steps: ['weekly/2'], next: ['2090-03-12', '2090-03-26'] },
  { from: 'weekly/2', due: '2090-03-12', steps: ['weekly'], next: ['2090-03-26', '2090-04-02'] },
  { from: 'yearly', due: '2091-01-01', steps: ['monthly'], next: ['2092-01-01', '2092-02-01'] },
  { from: 'yearly', due: '2091-01-01', steps: ['weekly'], next: ['2092-01-06', '2092-01-13'] },
  { from: 'yearly~', due: '2090-03-01', steps: ['yearly'], next: ['2091-01-01', '2092-01-01'] },
  { from: 'yearly~', due: '2090-03-01', steps: ['monthly'], next: ['2090-04-01', '2090-05-01'] },
  { from: 'weekly~', due: '2090-03-01', steps: ['weekly'], next: ['2090-04-02', '2090-04-09'] },
  // Hin und zurueck: nichts faellt aus, nichts kommt doppelt.
  { from: 'monthly', due: '2090-03-01', steps: ['yearly', 'monthly'], next: ['2090-04-01', '2090-05-01'] },
  { from: 'monthly', due: '2090-03-01', steps: ['weekly', 'monthly'], next: ['2090-04-01', '2090-05-01'] },
  { from: 'monthly', due: '2090-03-01', steps: ['yearly~', 'monthly'], next: ['2090-04-01', '2090-05-01'] },
  { from: 'weekly', due: '2090-03-05', steps: ['yearly', 'weekly'], next: ['2090-03-12', '2090-03-19'] },
  { from: 'weekly', due: '2090-03-05', steps: ['monthly', 'weekly'], next: ['2090-03-12', '2090-03-19'] },
  { from: 'yearly', due: '2091-01-01', steps: ['monthly', 'yearly'], next: ['2092-01-01', '2093-01-01'] },
  { from: 'yearly~', due: '2090-03-01', steps: ['yearly', 'yearly~'], next: ['2090-04-01', '2090-05-01'] },
  // Drei und mehr Wechsel.
  { from: 'monthly', due: '2090-03-01', steps: ['weekly', 'yearly', 'monthly'], next: ['2090-04-01', '2090-05-01'] },
  { from: 'monthly', due: '2090-03-01', steps: ['yearly', 'weekly', 'yearly', 'weekly/2'], next: ['2090-04-09', '2090-04-23'] },
  // Nur der Tag zieht um: je Woche, Monat oder Jahr bleibt es bei einer.
  { start: '2090-01-15', from: 'monthly', due: '2090-03-15', steps: ['2090-01-01'], next: ['2090-04-01', '2090-05-01'] },
  { start: '2090-01-15', from: 'monthly', due: '2090-03-15', steps: ['2090-01-28'], next: ['2090-04-28', '2090-05-28'] },
  { from: 'weekly', due: '2090-03-05', steps: ['2090-01-05'], next: ['2090-03-09', '2090-03-16'] },
  { from: 'yearly', due: '2091-01-01', steps: ['2090-06-15'], next: ['2092-06-15', '2093-06-15'] },
  { start: '2090-06-15', from: 'yearly', due: '2091-06-15', steps: ['2090-06-01'], next: ['2092-06-01', '2093-06-01'] },
  { start: '2090-01-15', from: 'weekly~', due: '2090-03-15', steps: ['2090-01-01'], next: ['2090-04-01', '2090-05-01'] },
  // Jaehrlich ueber den Jahreswechsel: weder zwei kurz nacheinander noch fast zwei Jahre Luecke.
  { start: '2090-12-31', from: 'yearly', due: '2091-12-31', steps: ['2090-01-01'], next: ['2093-01-01', '2094-01-01'] },
  { start: '2090-12-15', from: 'yearly', due: '2091-12-15', steps: ['2090-01-10'], next: ['2093-01-10', '2094-01-10'] },
  { start: '2090-01-05', from: 'yearly', due: '2091-01-05', steps: ['2090-12-05'], next: ['2091-12-05', '2092-12-05'] },
  { start: '2090-06-15', from: 'yearly', due: '2091-06-15', steps: ['2090-03-15'], next: ['2092-03-15', '2093-03-15'] },
  // Bei mehreren Wochen, Monaten oder Jahren Abstand gilt der naehere Zeitraum,
  // gezaehlt in Kalenderwochen und -monaten.
  { from: 'weekly/2', due: '2090-03-12', steps: ['2090-01-05'], next: ['2090-03-30', '2090-04-13'] },
  { start: '2090-01-15', from: 'monthly/2', due: '2090-03-15', steps: ['2090-01-01'], next: ['2090-05-01', '2090-07-01'] },
  { start: '2090-01-15', from: 'monthly/6', due: '2090-07-15', steps: ['2090-06-15'], next: ['2090-12-15', '2091-06-15'] },
  { start: '2090-03-15', from: 'monthly/3', due: '2090-06-15', steps: ['2090-02-15'], next: ['2090-08-15', '2090-11-15'] },
  { start: '2090-01-15', from: 'monthly/3', due: '2090-04-15', steps: ['2090-02-15'], next: ['2090-08-15', '2090-11-15'] },
  { from: 'weekly/3', due: '2090-03-05', steps: ['2090-01-10'], next: ['2090-03-14', '2090-04-04'] },
  { from: 'yearly/3', due: '2093-01-01', steps: ['2091-06-01'], next: ['2097-06-01', '2100-06-01'] },
  { start: '2090-01-15', from: 'monthly/3~', due: '2090-03-15', steps: ['2090-01-28'], next: ['2090-04-28', '2090-05-28'] },
  // Tag und Rhythmus, in beiden Reihenfolgen, und der Tag hin und zurueck.
  { from: 'monthly', due: '2090-03-01', steps: ['weekly', '2090-01-05'], next: ['2090-04-06', '2090-04-13'] },
  { start: '2090-01-15', from: 'monthly', due: '2090-03-15', steps: ['2090-01-01', 'weekly'], next: ['2090-04-02', '2090-04-09'] },
  { start: '2090-01-15', from: 'monthly', due: '2090-03-15', steps: ['2090-01-01', '2090-01-15'], next: ['2090-04-15', '2090-05-15'] },
  // Beendet und neu begonnen: der Starttag bleibt der letzte der Serie, auch wenn
  // ihre erste Buchung ein anderes Datum traegt (#3493).
  { from: 'monthly', due: '2090-03-01', steps: ['end', 'monthly'], next: ['2090-04-01', '2090-05-01'] },
  { from: 'monthly', due: '2090-03-01', steps: ['end', 'weekly'], next: ['2090-04-02', '2090-04-09'] },
  { from: 'monthly', due: '2090-03-01', steps: ['yearly', 'end', 'monthly'], next: ['2090-04-01', '2090-05-01'] },
  { from: 'monthly', due: '2091-01-01', steps: ['yearly', 'end', 'monthly'], next: ['2091-02-01', '2091-03-01'] },
  { from: 'monthly', due: '2090-03-01', steps: ['end', 'yearly', 'monthly'], next: ['2090-04-01', '2090-05-01'] },
  { from: 'monthly', due: '2091-01-01', steps: ['yearly', 'end', 'yearly'], next: ['2092-01-01', '2093-01-01'] },
  { start: '2090-01-15', from: 'monthly', due: '2090-03-15', steps: ['end', 'monthly'], next: ['2090-04-15', '2090-05-15'] },
  { start: '2090-01-15', from: 'monthly', due: '2090-03-15', steps: ['2090-01-28', 'end', 'monthly'], next: ['2090-04-28', '2090-05-28'] },
];

test('#3489: die Tabelle der Uebergaenge, ueber beide Routen', async () => {
  const rhythm = (/** @type {string} */ short) => {
    const [, interval, count, smooth] = /** @type {RegExpMatchArray} */ (short.match(/^(\w+?)(?:\/(\d+))?(~?)$/));
    return { recurrence_interval: interval, recurrence_interval_count: Number(count ?? 1), recurrence_virtual: smooth ? 1 : 0 };
  };
  const wrong = [];
  for (const row of TRANSITIONS) for (const path of ['/series', '']) {
    const label = `${row.from} ${row.due} -> ${row.steps.join(' -> ')} (PUT /:id${path})`;
    const anchor = insertSeries(label, row.start ?? '2090-01-01', []);
    await seriesPut(anchor, { recurrence_confirm: 1, ...rhythm(row.from) });
    // Die Serie laeuft schon: ihre erste Buchung ist gebucht und zieht nicht mit.
    db.prepare("UPDATE budget_entries SET date = '2020-01-01' WHERE id = ?").run(anchor);
    await openMonths(row.due.slice(0, 7));
    const id = occurrenceOn(anchor, row.due);
    await call('PATCH', `/${id}/confirm`, { body: { amount: 77 } });
    for (const step of row.steps) {
      if (step === 'end') await seriesPut(anchor, { is_recurring: 0 }, '');
      else if (/^\d/.test(step)) await seriesPut(anchor, { start_date: step });
      else {
        const running = db.prepare('SELECT is_recurring FROM budget_entries WHERE id = ?').get(anchor).is_recurring;
        await seriesPut(running || !path ? anchor : id, { is_recurring: 1, recurrence_confirm: 1, ...rhythm(step) }, path);
      }
    }
    const [from, to] = [row.due.slice(0, 7), row.next[1].slice(0, 7)];
    for (let [y, m] = [from.split('-').map(Number)].flat(); `${y}-${String(m).padStart(2, '0')}` <= to; m === 12 ? (y += 1, m = 1) : m += 1) {
      await openMonths(`${y}-${String(m).padStart(2, '0')}`);
    }
    const got = db.prepare(`SELECT date FROM budget_entries WHERE recurrence_parent_id = ? AND date > ? ORDER BY date LIMIT 2`)
      .all(anchor, row.due).map((/** @type {{ date: string }} */ entry) => entry.date);
    const kept = db.prepare('SELECT date, ABS(amount) AS amount, is_pending FROM budget_entries WHERE id = ?').get(id);
    if (got.join() !== row.next.join()) wrong.push(`${label}: ${got.join(', ')} statt ${row.next.join(', ')}`);
    if (kept?.date !== row.due || kept.amount !== 77 || kept.is_pending) wrong.push(`${label}: bestaetigte ${JSON.stringify(kept)}`);
  }
  assert.deepEqual(wrong, []);
});

test('#3489: bis wann eine bestaetigte Buchung gilt, steht an ihr und bleibt', async () => {
  const untilOf = (/** @type {any} */ id) => db.prepare('SELECT covers_until FROM budget_entries WHERE id = ?').get(id).covers_until;
  const anchor = await waitingSeries('coverage', '2090-02', '2090-03');
  const [february, march] = ['2090-02-01', '2090-03-01'].map((day) => occurrenceOn(anchor, day));
  await call('PATCH', `/${march}/confirm`, { body: {} });
  await seriesPut(anchor, { recurrence_interval: 'yearly' });
  // Der Februar stammt aus dem alten Rhythmus und gilt weiter bis zu dessen naechstem Tag.
  await call('PATCH', `/${february}/confirm`, { body: {} });
  assert.deepEqual([untilOf(february), untilOf(march)], ['2090-03-01', '2090-04-01']);
  // Beendet kennt niemand mehr das Raster; eine Korrektur darf den Tag nicht verlieren.
  await seriesPut(anchor, { is_recurring: 0 }, '');
  await seriesPut(march, { title: 'corrected' }, '');
  await seriesPut(anchor, { is_recurring: 1, recurrence_interval: 'monthly' }, '');
  assert.equal(gridFromOf(anchor), '2090-04-01');
});

test('#3489: zieht nach der Bestaetigung nur der Tag um, gilt das auch nach einem Neustart', async () => {
  const anchor = insertSeries('moved day, restarted', '2090-01-15', []);
  await seriesPut(anchor, { recurrence_confirm: 1 });
  await openMonths('2090-03');
  await call('PATCH', `/${occurrenceOn(anchor, '2090-03-15')}/confirm`, { body: {} });
  await seriesPut(anchor, { start_date: '2090-01-01' });
  await seriesPut(anchor, { is_recurring: 0 }, '');
  await seriesPut(anchor, { is_recurring: 1, date: '2090-01-01' }, '');
  await openMonths('2090-03', '2090-04');
  assert.deepEqual(datesOf(anchor).filter((/** @type {string} */ d) => d >= '2090-03'), ['2090-03-15', '2090-04-01']);
});

/** Eine Serie, die von Anfang an in diesem Rhythmus laeuft: geaendert begaenne er erst heute. */
const seriesSince = (/** @type {string} */ title, /** @type {string} */ start, /** @type {string} */ interval, count = 1) => {
  const anchor = insertSeries(title, start, []);
  db.prepare('UPDATE budget_entries SET recurrence_interval = ?, recurrence_interval_count = ? WHERE id = ?').run(interval, count, anchor);
  return anchor;
};
/** An einem frueheren Tag beendet; `null`: vor v296, da hielt ihn niemand fest. */
const endedOn = (/** @type {any} */ anchor, /** @type {string|null} */ day) => {
  db.prepare('UPDATE budget_entries SET is_recurring = 0 WHERE id = ?').run(anchor);
  db.prepare('UPDATE budget_series_ended SET ended_on = ? WHERE anchor_id = ?').run(day, anchor);
  if (!day) db.prepare('UPDATE budget_series_ended SET start_date = NULL WHERE anchor_id = ?').run(anchor);
};

for (const path of ['', '/series']) test(`#3489: PUT /:id${path}: eine bestaetigte Zahlung des alten Rhythmus behaelt ihren Betrag, wieder geoeffnet`, async () => {
  for (const known of [true, false]) {
    const anchor = await waitingSeries(`reopened${path}${known}`, '2090-02', '2090-03');
    const march = occurrenceOn(anchor, '2090-03-01');
    const read = () => db.prepare('SELECT title, amount, covers_until FROM budget_entries WHERE id = ?').get(march);
    await call('PATCH', `/${march}/confirm`, { body: {} });
    // Vor v296 bestaetigt: ihren Zeitraum hat niemand festgehalten.
    if (!known) db.prepare('UPDATE budget_entries SET covers_until = NULL WHERE id = ?').run(march);
    await seriesPut(anchor, { recurrence_interval: 'weekly', amount: -10 }, path);
    await seriesPut(march, { is_pending: 1 }, '');
    await seriesPut(anchor, { title: 'neu' });
    assert.deepEqual(read(), { title: 'neu', amount: -40, covers_until: '2090-04-01' });
    assert.deepEqual(await datesBetween(anchor, '2090-03-01', '2090-04-09'), ['2090-03-01', '2090-04-02', '2090-04-09']);
  }
});

for (const [interval, moved] of [['monthly', '2090-01-15'], ['weekly', '2090-01-03']]) {
  test(`#3489: zog nur der Tag um (${interval}), ist die wieder geoeffnete Zahlung eine wie jede andere`, async () => {
    const anchor = seriesSince(`reopened, moved day ${interval}`, '2090-01-01', interval);
    await seriesPut(anchor, { recurrence_confirm: 1 });
    await openMonths('2090-02', '2090-03');
    const paid = db.prepare("SELECT id FROM budget_entries WHERE recurrence_parent_id = ? AND date >= '2090-03-01' ORDER BY date").get(anchor)?.id;
    await call('PATCH', `/${paid}/confirm`, { body: {} });
    await seriesPut(anchor, { start_date: moved });
    await seriesPut(paid, { is_pending: 1 }, '');
    await seriesPut(anchor, { amount: -55 });
    assert.deepEqual(db.prepare('SELECT amount, covers_until FROM budget_entries WHERE id = ?').get(paid), { amount: -55, covers_until: null });
  });
}

test('#3493: eine beendete Serie neu begonnen laesst vergangene Monate, wie sie sind', async () => {
  const today = new Date();
  /** Der Monat, der `back` Monate zurueckliegt. */
  const month = (/** @type {number} */ back) => {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - back, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  };
  for (const path of ['/series', '']) {
    const anchor = insertSeries(`restarted late${path}`, `${month(5)}-01`, []);
    await openMonths(month(4), month(3));
    endedOn(anchor, `${month(3)}-15`);
    const before = datesOf(anchor);
    assert.deepEqual(before, [`${month(4)}-01`, `${month(3)}-01`]);
    // Ueber den Serien-PUT geht der Neustart nur an einem Vorkommen.
    await seriesPut(path ? occurrenceOn(anchor, `${month(3)}-01`) : anchor, { is_recurring: 1, recurrence_interval: 'weekly' }, path);
    await openMonths(month(4), month(3), month(2));
    const past = datesOf(anchor).filter((/** @type {string} */ d) => d < `${month(1)}-01`);
    assert.deepEqual(past, before, `PUT /:id${path}`);
  }
  // Eine Einzelbuchung, die erst jetzt zur Serie wird, fuellt die Monate seit
  // ihrem Datum weiter: dort gab es noch keine Serie (#1035).
  const single = insertEntry({ title: 'first time', amount: -5, category: 'subscriptions', date: `${month(3)}-01` });
  await seriesPut(single, { is_recurring: 1, recurrence_interval: 'monthly' }, '');
  await openMonths(month(2));
  assert.deepEqual(datesOf(single), [`${month(2)}-01`]);
});

test('#3493: derselbe Rhythmus geht weiter: geaenderte und noch offene Buchungen bleiben', async () => {
  const anchor = await waitingSeries('continued', '2090-03', '2090-04');
  const [march, april] = ['2090-03-01', '2090-04-01'].map((day) => occurrenceOn(anchor, day));
  await call('PATCH', `/${march}/confirm`, { body: {} });
  await seriesPut(april, { title: 'edited by hand' }, '');
  await seriesPut(anchor, { is_recurring: 0 }, '');
  await seriesPut(anchor, { is_recurring: 1, recurrence_confirm: 1 }, '');
  // Der Februar war nie geoeffnet: die vorab bezahlte Maerzrate ersetzt ihn nicht.
  await openMonths('2090-02', '2090-03', '2090-04', '2090-05');
  assert.deepEqual(datesOf(anchor).filter((/** @type {string} */ d) => d >= '2090-02'), ['2090-02-01', '2090-03-01', '2090-04-01', '2090-05-01']);
  assert.equal(db.prepare('SELECT title FROM budget_entries WHERE id = ?').get(april)?.title, 'edited by hand');
});

/** Heute plus `days`, als Tag. */
const dayFromNow = (/** @type {number} */ days) => shiftDateKey(todayKey(db), days);
/** Alle Vorkommen von `from` bis `to`, nach dem Aufruf jedes Monats dazwischen. */
const datesBetween = async (/** @type {any} */ anchor, /** @type {string} */ from, /** @type {string} */ to) => {
  for (let day = `${from.slice(0, 7)}-01`; day <= to; day = shiftDateKey(`${day.slice(0, 7)}-28`, 4).replace(/..$/, '01')) await openMonths(day.slice(0, 7));
  return datesOf(anchor).filter((/** @type {string} */ d) => d >= from && d <= to);
};

test('#3493: eine heute bezahlte, vorher faellige Rate bekommt beim Neustart keine zweite', async () => {
  const anchor = seriesSince('paid today', dayFromNow(-58), 'weekly', 4);
  await seriesPut(anchor, { recurrence_confirm: 1 });
  await datesBetween(anchor, dayFromNow(-2), dayFromNow(-2));
  await call('PATCH', `/${occurrenceOn(anchor, dayFromNow(-2))}/confirm`, { body: { date: dayFromNow(0) } });
  // Der neue Rhythmus steht schon beim Beenden: der alte gilt trotzdem fuer die bezahlte Rate.
  await seriesPut(anchor, { is_recurring: 0, recurrence_interval_count: 1 }, '');
  await seriesPut(anchor, { is_recurring: 1, recurrence_confirm: 1 }, '');
  assert.deepEqual(await datesBetween(anchor, dayFromNow(-2), dayFromNow(33)), [0, 26, 33].map(dayFromNow));
});

test('#3493: endete die Serie vor ihrem zweiten Faelligkeitstag, bleibt die Pause trotzdem leer', async () => {
  const anchor = seriesSince('never repeated', dayFromNow(-200), 'yearly');
  endedOn(anchor, dayFromNow(-190));
  await seriesPut(anchor, { is_recurring: 1, recurrence_interval: 'weekly' }, '');
  assert.deepEqual(await datesBetween(anchor, dayFromNow(-200), dayFromNow(-1)), []);
});

test('#3493: aus und gleich wieder ein verliert keine faellige Buchung', async () => {
  const anchor = seriesSince('toggled', dayFromNow(-70), 'weekly');
  await seriesPut(anchor, { is_recurring: 0 }, '');
  await seriesPut(anchor, { is_recurring: 1 }, '');
  const days = (await datesBetween(anchor, dayFromNow(-35), dayFromNow(14)));
  // Der Monat der ersten Buchung gehoert ihr, deshalb erst danach.
  assert.deepEqual(days, [-35, -28, -21, -14, -7, 0, 7, 14].map(dayFromNow));
});

test('#3493: eine korrigierte erste Buchung verschiebt beim Neustart nichts', async () => {
  const anchor = await waitingSeries('corrected first', '2090-02', '2090-03', '2090-04');
  await seriesPut(anchor, { date: '2090-01-28' }, '');
  await call('PATCH', `/${occurrenceOn(anchor, '2090-02-01')}/confirm`, { body: {} });
  // Ein verlegtes und ein geaendertes Vorkommen bleiben ebenso.
  await seriesPut(occurrenceOn(anchor, '2090-03-01'), { date: '2090-03-04' }, '');
  const april = occurrenceOn(anchor, '2090-04-01');
  await seriesPut(april, { title: 'edited by hand' }, '');
  await seriesPut(anchor, { is_recurring: 0 }, '');
  // Der Dialog schickt das Datum der ersten Buchung unveraendert mit.
  await seriesPut(anchor, { is_recurring: 1, recurrence_confirm: 1, date: '2090-01-28' }, '');
  assert.deepEqual(await datesBetween(anchor, '2090-02-01', '2090-05-31'), ['2090-02-01', '2090-03-04', '2090-04-01', '2090-05-01']);
  assert.equal(db.prepare('SELECT title FROM budget_entries WHERE id = ?').get(april)?.title, 'edited by hand');
});

test('#3493: beim Neustart ein anderer Tag: der naechste Monat faellt nicht aus', async () => {
  const anchor = insertSeries('restarted on another day', '2090-01-15', []);
  await seriesPut(anchor, { recurrence_confirm: 1 });
  await openMonths('2090-02');
  await call('PATCH', `/${occurrenceOn(anchor, '2090-02-15')}/confirm`, { body: {} });
  await seriesPut(anchor, { is_recurring: 0 }, '');
  await seriesPut(anchor, { is_recurring: 1, recurrence_confirm: 1, date: '2090-01-01' }, '');
  assert.deepEqual(await datesBetween(anchor, '2090-02-01', '2090-04-30'), ['2090-02-15', '2090-03-01', '2090-04-01']);
});

test('#3493: nach dem Beenden bestaetigt, gilt die Buchung bis zum naechsten Tag des letzten Rasters', async () => {
  const anchor = await waitingSeries('confirmed after the end', '2090-02');
  const february = occurrenceOn(anchor, '2090-02-01');
  await seriesPut(anchor, { is_recurring: 0 }, '');
  await call('PATCH', `/${february}/confirm`, { body: {} });
  assert.equal(db.prepare('SELECT covers_until FROM budget_entries WHERE id = ?').get(february)?.covers_until, '2090-03-01');
});

test('#3493: eine geglaettete Serie ohne Glaettung neu begonnen bucht wieder den ganzen Betrag', async () => {
  const anchor = insertSeries('smoothed', '2090-01-01', []);
  await seriesPut(anchor, { amount: -1200, recurrence_interval: 'yearly', recurrence_virtual: 1 });
  await openMonths('2091-01');
  assert.equal(db.prepare('SELECT amount FROM budget_entries WHERE id = ?').get(occurrenceOn(anchor, '2091-01-01'))?.amount, -100);
  await seriesPut(anchor, { is_recurring: 0 }, '');
  await seriesPut(anchor, { is_recurring: 1 }, '');
  await openMonths('2091-01');
  assert.equal(db.prepare('SELECT amount FROM budget_entries WHERE id = ?').get(occurrenceOn(anchor, '2091-01-01'))?.amount, -1200);
});

test('#3493: der neu begonnenen Serie gehoeren die neuen Werte und Zustaendigen', async () => {
  const anchor = insertSeries('new values', '2090-01-01', []);
  await seriesPut(anchor, { is_recurring: 0 }, '');
  await seriesPut(anchor, { is_recurring: 1, title: 'renamed', amount: -150, end_date: '2090-03-15' }, '');
  await openMonths('2090-02', '2090-03', '2090-04');
  const rows = db.prepare('SELECT title, amount, date FROM budget_entries WHERE recurrence_parent_id = ? ORDER BY date').all(anchor);
  assert.deepEqual(rows, ['2090-02-01', '2090-03-01'].map((date) => ({ title: 'renamed', amount: -150, date })));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM budget_series_ended WHERE anchor_id = ?').get(anchor)?.n, 0);
});

/**
 * Eine Monatsserie mit Bestaetigung, heute beendet: ein vergangenes Vorkommen, dann ab
 * heute ein bestaetigtes, ein von Hand in jedem Feld geaendertes und ein offenes.
 * Die erste Buchung hat keine Zustaendigen, die Vorkommen A und B.
 * @param {string} title
 */
const endedWithOpen = async (title) => {
  const anchor = insertSeries(title, dayFromNow(-75), []);
  await seriesPut(anchor, { recurrence_confirm: 1, responsible_user_ids: [A, B] });
  await datesBetween(anchor, dayFromNow(-75), dayFromNow(110));
  /** @type {{ id: number, date: string }[]} */
  const rows = db.prepare('SELECT id, date FROM budget_entries WHERE recurrence_parent_id = ? ORDER BY date').all(anchor);
  const past = rows.filter((row) => row.date < dayFromNow(0));
  const [paid, edited, open] = rows.filter((row) => row.date >= dayFromNow(0));
  await call('PATCH', `/${paid.id}/confirm`, { body: { amount: 77 } });
  // Wie vor v296 bestaetigt: ohne den Zeitraum, den die Zahlung abdeckt.
  db.prepare('UPDATE budget_entries SET covers_until = NULL WHERE id = ?').run(paid.id);
  const account = db.prepare("INSERT INTO budget_accounts (name, type, created_by) VALUES (?, 'checking', ?)").run(`${title} by hand`, A).lastInsertRowid;
  await seriesPut(edited.id, { title: 'von Hand', amount: -41, category: 'food', subcategory: 'groceries', account_id: account, visibility: 'private', responsible_user_ids: [A] }, '');
  // Ein Vorkommen von heute gehoert schon zu denen, die der Neustart aendert.
  db.prepare('UPDATE budget_entries SET due_date = date, date = ? WHERE id = ?').run(dayFromNow(0), open.id);
  await seriesPut(anchor, { is_recurring: 0 }, '');
  return { anchor, past: past[past.length - 1].id, paid: paid.id, edited: edited.id, open: open.id };
};
const RESTART_COLUMNS = 'title, amount, category, subcategory, account_id, visibility, is_pending';
const valuesOf = (/** @type {any} */ id) => ({
  ...db.prepare(`SELECT ${RESTART_COLUMNS} FROM budget_entries WHERE id = ?`).get(id),
  who: db.prepare('SELECT user_id FROM budget_entry_responsibles WHERE entry_id = ? ORDER BY user_id').pluck().all(id),
});

// Ueber die erste Buchung und ueber ein Vorkommen gestartet, gilt dasselbe (#3507).
for (const path of ['', '/series']) {
  const restart = (/** @type {any} */ s, /** @type {Record<string, unknown>} */ body) => seriesPut(path ? s.open : s.anchor, { is_recurring: 1, recurrence_confirm: 1, ...body }, path);

  test(`#3493: PUT /:id${path}: neue Werte beim Neustart gelten fuer jede offene Buchung ab heute`, async () => {
    const s = await endedWithOpen(`restart values${path}`);
    const [past, paid] = [s.past, s.paid].map(valuesOf);
    const account = db.prepare("INSERT INTO budget_accounts (name, type, created_by) VALUES (?, 'checking', ?)").run(`restart${path}`, A).lastInsertRowid;
    await restart(s, { title: 'neu', amount: -55, category: 'housing', subcategory: 'rent_mortgage', account_id: account, responsible_user_ids: [B] });
    const next = { title: 'neu', amount: -55, category: 'housing', subcategory: 'rent_mortgage', account_id: account, visibility: 'shared', is_pending: 1, who: [B] };
    assert.deepEqual([s.edited, s.open].map(valuesOf), [{ ...next, visibility: 'private' }, next]);
    assert.deepEqual([s.past, s.paid].map(valuesOf), [past, paid], 'Vergangenes und Bestaetigtes bleibt');
  });

  test(`#3493: PUT /:id${path}: was der Neustart nicht aendert, bleibt an den Buchungen, auch wenn der Dialog es mitschickt`, async () => {
    const s = await endedWithOpen(`restart same${path}`);
    const before = valuesOf(s.edited);
    // Die erste Buchung traegt keine Unterkategorie, der Server ergaenzt die der Kategorie.
    db.prepare('INSERT INTO budget_entry_responsibles (entry_id, user_id) VALUES (?, ?), (?, ?)').run(s.anchor, A, s.anchor, B);
    const same = { title: `restart same${path}`, category: 'subscriptions', account_id: null, visibility: 'shared', responsible_user_ids: [B, A] };
    await restart(s, { ...same, amount: -40 });
    assert.deepEqual(valuesOf(s.edited), before);
    await seriesPut(s.anchor, { is_recurring: 0 }, '');
    await restart(s, { ...same, amount: -55 });
    assert.deepEqual(valuesOf(s.edited), { ...before, amount: -55 });
    await seriesPut(s.anchor, { is_recurring: 0 }, '');
    await restart(s, {});
    assert.deepEqual(valuesOf(s.edited), { ...before, amount: -55 });
  });

  test(`#3493: PUT /:id${path}: eine offene Buchung aus dem frueheren Rhythmus behaelt beim Neustart ihre Werte`, async () => {
    const s = await endedWithOpen(`restart rhythm${path}`);
    const day = db.prepare('SELECT date FROM budget_entries WHERE id = ?').get(s.open)?.date;
    await seriesPut(s.open, { date: shiftDateKey(day, 2) }, '');
    const before = valuesOf(s.open);
    await restart(s, { title: 'neu', amount: -5, category: 'food', recurrence_interval: 'weekly', responsible_user_ids: [B] });
    assert.deepEqual(valuesOf(s.open), before);
  });

  test(`#3493: PUT /:id${path}: beim Neustart privat gestellt, ist es die ganze Serie`, async () => {
    const s = await endedWithOpen(`restart private${path}`);
    await restart(s, { visibility: 'private' });
    assert.deepEqual([s.past, s.paid, s.edited, s.open].map((id) => valuesOf(id).visibility), Array(4).fill('private'));
  });

  test(`#3493: PUT /:id${path}: schon beim Beenden privat gestellt, bleibt nach dem Neustart keine Buchung sichtbar`, async () => {
    const s = await endedWithOpen(`restart was private${path}`);
    const seen = () => [s.past, s.paid, s.edited, s.open].map((id) => valuesOf(id).visibility);
    await seriesPut(s.anchor, { visibility: 'shared_amount' }, '');
    await restart(s, { visibility: 'shared_amount' });
    assert.deepEqual(seen(), ['shared_amount', 'shared_amount', 'private', 'shared_amount'], 'nur enger, nie weiter');
    await seriesPut(s.anchor, { is_recurring: 0, visibility: 'private' }, '');
    await restart(s, { visibility: 'private' });
    assert.deepEqual(seen(), Array(4).fill('private'));
    await seriesPut(s.anchor, { is_recurring: 0 }, '');
    await restart(s, { visibility: 'shared' });
    assert.deepEqual(seen(), Array(4).fill('shared'), 'die Freigabe ist eine Aenderung und gilt fuer alle');
  });

  test(`#3493: PUT /:id${path}: der Neustart rundet auf Cent, bevor er vergleicht und schreibt`, async () => {
    const s = await endedWithOpen(`restart cents${path}`);
    db.prepare('UPDATE budget_entries SET amount = -40.004 WHERE id = ?').run(s.anchor);
    await restart(s, {});
    assert.equal(valuesOf(s.edited).amount, -41);
    await seriesPut(s.anchor, { is_recurring: 0 }, '');
    await restart(s, { amount: -55.001 });
    assert.equal(valuesOf(s.open).amount, -55);
    assert.equal(db.prepare('SELECT amount FROM budget_series WHERE anchor_id = ?').pluck().get(s.anchor), -55);
  });

  test(`#3493: PUT /:id${path}: Kategorie und Unterkategorie muessen beim Neustart zusammenpassen`, async () => {
    const s = await endedWithOpen(`restart category${path}`);
    db.prepare("UPDATE budget_entries SET subcategory = 'subscription_entertainment' WHERE id = ?").run(s.anchor);
    const before = valuesOf(s.open);
    for (const body of [{ category: 'food' }, { subcategory: 'groceries' }]) {
      const r = await call('PUT', `/${path ? s.open : s.anchor}${path}`, { body: { is_recurring: 1, ...body } });
      assert.deepEqual([r.status, r.body.reason], [400, 'entry_subcategory_invalid'], JSON.stringify(body));
    }
    assert.deepEqual(valuesOf(s.open), before);
    await restart(s, { subcategory: null });
    assert.equal(db.prepare('SELECT subcategory FROM budget_series WHERE anchor_id = ?').pluck().get(s.anchor), 'subscription_entertainment');
    const other = db.prepare("SELECT key FROM budget_subcategories WHERE category_key = 'subscriptions' AND key != 'subscription_entertainment' ORDER BY key").pluck().get();
    await seriesPut(s.anchor, { is_recurring: 0 }, '');
    await restart(s, { subcategory: other });
    assert.deepEqual([s.edited, s.open].map((id) => [valuesOf(id).category, valuesOf(id).subcategory]), Array(2).fill(['subscriptions', other]), 'nur die Unterkategorie geaendert');
  });

  test(`#3493: PUT /:id${path}: wer schon zustaendig war, bleibt es beim Neustart, auch ohne noch zum Haushalt zu gehoeren`, async () => {
    const s = await endedWithOpen(`restart former member${path}`);
    const former = db.prepare("INSERT INTO users (username, display_name, password_hash, role, deactivated_at) VALUES (?, 'F', 'x', 'member', '2026-01-01T00:00:00Z')").run(`former${path}`).lastInsertRowid;
    db.prepare('INSERT INTO budget_entry_responsibles (entry_id, user_id) VALUES (?, ?)').run(s.anchor, former);
    await restart(s, { responsible_user_ids: [former] });
    assert.deepEqual(valuesOf(s.open).who, [A, B], 'unveraendert mitgeschickt');
  });

  test(`#3493: PUT /:id${path}: geglaettet neu begonnen, tragen die offenen Buchungen den neuen Monatsanteil und kein Konto`, async () => {
    const s = await endedWithOpen(`restart smoothed${path}`);
    const smoothed = { recurrence_interval: 'yearly', recurrence_interval_count: 2, recurrence_virtual: 1 };
    // An einem Vorkommen ist der Betrag dessen Monatsanteil (#1546).
    const amount = (/** @type {number} */ share) => (path ? share : share * 24);
    // An der ersten Buchung: nur dort nimmt sie den Betrag selbst an.
    await seriesPut(s.anchor, { is_recurring: 1, recurrence_confirm: 1, ...smoothed, amount: -2400 }, '');
    await datesBetween(s.anchor, dayFromNow(0), dayFromNow(200));
    const last = datesOf(s.anchor).at(-1);
    const id = s.open = occurrenceOn(s.anchor, last);
    assert.equal(valuesOf(id).amount, -100);
    await seriesPut(id, { amount: -90 }, '');
    await seriesPut(s.anchor, { is_recurring: 0 }, '');
    await restart(s, { ...smoothed, amount: amount(-100) });
    assert.equal(valuesOf(id).amount, -90, 'gleicher Betrag: die Korrektur bleibt');
    const account = db.prepare("INSERT INTO budget_accounts (name, type, created_by) VALUES (?, 'checking', ?)").run(`smoothed${path}`, A).lastInsertRowid;
    await seriesPut(s.anchor, { is_recurring: 0 }, '');
    await restart(s, { ...smoothed, amount: amount(-200), account_id: account });
    assert.deepEqual([valuesOf(id).amount, valuesOf(id).account_id], [-200, null]);
    assert.equal(db.prepare('SELECT full_amount FROM budget_series WHERE anchor_id = ?').pluck().get(s.anchor), -4800);
  });
}

test('#3493: das Beenden bucht nichts nach; nie geoeffnete Monate davor kommen nach dem Neustart wie vorher', async () => {
  const anchor = seriesSince('nothing booked by ending', dayFromNow(-70), 'weekly');
  await seriesPut(anchor, { is_recurring: 0 }, '');
  assert.deepEqual(datesOf(anchor), []);
  // Beendet am Faelligkeitstag: der gehoerte noch der Serie, die Pause beginnt danach.
  db.prepare('UPDATE budget_series_ended SET ended_on = ? WHERE anchor_id = ?').run(dayFromNow(-14), anchor);
  await seriesPut(anchor, { is_recurring: 1 }, '');
  assert.deepEqual(await datesBetween(anchor, dayFromNow(-28), dayFromNow(7)), [-28, -21, -14, 0, 7].map(dayFromNow));
});

for (const path of ['', '/series']) test(`#3493: PUT /:id${path}: in der Pause verlegt, zaehlt das neue Datum`, async () => {
  const anchor = insertSeries(`moved in the break${path}`, '2090-01-01', []);
  await openMonths('2090-02');
  const february = occurrenceOn(anchor, '2090-02-01');
  await seriesPut(anchor, { is_recurring: 0 }, '');
  await seriesPut(anchor, { date: '2090-01-15' }, '');
  await seriesPut(path ? february : anchor, { is_recurring: 1 }, path);
  assert.deepEqual(await datesBetween(anchor, '2090-02-01', '2090-03-31'), ['2090-02-15', '2090-03-15']);
});

test('#3493: vor dem Update beendet: der Starttag kommt von den letzten Vorkommen', async () => {
  const corrected = insertSeries('old, corrected first', '2090-01-01', []);
  await openMonths('2090-02', '2090-03', '2090-04');
  await seriesPut(corrected, { date: '2090-01-28' }, '');
  // Auch das letzte einzeln verlegt, und davon weiss der alte Stand nichts.
  db.prepare("UPDATE budget_entries SET date = '2090-04-09' WHERE id = ?").run(occurrenceOn(corrected, '2090-04-01'));
  endedOn(corrected, null);
  await seriesPut(corrected, { is_recurring: 1 }, '');
  assert.deepEqual(await datesBetween(corrected, '2090-02-01', '2090-06-30'),
    ['2090-02-01', '2090-03-01', '2090-04-01', '2090-04-09', '2090-05-01', '2090-06-01']);

  // Der 31. faellt in kurzen Monaten auf deren letzten Tag und bleibt trotzdem der 31.
  const last = insertSeries('old, month end', '2090-01-31', []);
  await openMonths('2090-02', '2090-04');
  endedOn(last, null);
  await seriesPut(last, { is_recurring: 1 }, '');
  assert.deepEqual(await datesBetween(last, '2090-04-01', '2090-05-31'), ['2090-04-30', '2090-05-31']);
});

test('#3493: nie geoeffnete Monate vor einer bestaetigten Rate entstehen beim Neustart im alten Rhythmus', async () => {
  const anchor = insertSeries('gap before the paid one', '2090-01-01', []);
  await seriesPut(anchor, { amount: -1200, recurrence_interval: 'yearly', recurrence_virtual: 1, recurrence_confirm: 1, responsible_user_ids: [A, B] });
  await openMonths('2090-04');
  const april = occurrenceOn(anchor, '2090-04-01');
  await call('PATCH', `/${april}/confirm`, { body: {} });
  await seriesPut(anchor, { responsible_user_ids: [B] }, '');
  await seriesPut(anchor, { is_recurring: 0 }, '');
  // Ueber die Route des Vorkommens und an der ersten Buchung gilt dasselbe.
  await seriesPut(anchor, { is_recurring: 1, recurrence_interval: 'monthly', recurrence_confirm: 1 }, '');
  const march = db.prepare('SELECT * FROM budget_entries WHERE id = ?').get(occurrenceOn(anchor, '2090-03-01'));
  assert.deepEqual([march?.amount, march?.is_pending], [-100, 1], 'der Monatsanteil, und er wartet');
  assert.deepEqual(db.prepare('SELECT user_id FROM budget_entry_responsibles WHERE entry_id = ?').pluck().all(march?.id), [B]);
  assert.equal(gridFromOf(anchor), '2090-05-01');
});

test('#3493: ohne Bestaetigung neu begonnen wartet auch das Offene nicht mehr', async () => {
  const anchor = await waitingSeries('no more waiting', '2090-02');
  await seriesPut(anchor, { is_recurring: 0 }, '');
  await seriesPut(anchor, { is_recurring: 1 }, '');
  await openMonths('2090-03');
  assert.deepEqual(occurrences(anchor), ['2090-02-01 -40 gebucht', '2090-03-01 -40 gebucht']);
});

for (const path of ['', '/series']) test(`#3493: PUT /:id${path}: Rhythmus schon beim Beenden geaendert, nach dem Ende bestaetigt`, async () => {
  const anchor = await waitingSeries(`rhythm at the end${path}`, '2090-02');
  const february = occurrenceOn(anchor, '2090-02-01');
  await seriesPut(anchor, { is_recurring: 0, recurrence_interval: 'yearly' }, '');
  await call('PATCH', `/${february}/confirm`, { body: {} });
  // Ihr Zeitraum endet im Rhythmus, in dem sie faellig war: monatlich.
  assert.equal(db.prepare('SELECT covers_until FROM budget_entries WHERE id = ?').get(february)?.covers_until, '2090-03-01');
  // Auch ohne diesen Vermerk (vor dem Update bestaetigt) gilt das alte Raster.
  db.prepare('UPDATE budget_entries SET covers_until = NULL WHERE id = ?').run(february);
  await seriesPut(path ? february : anchor, { is_recurring: 1, recurrence_interval: 'weekly', recurrence_confirm: 1 }, path);
  assert.equal(gridFromOf(anchor), '2090-03-01');
});

for (const path of ['/series', '']) {
  for (const confirm of [1, 0]) test(`#3489: PUT /:id${path}: ein verlegtes Vorkommen geht beim neuen Rhythmus nicht verloren (confirm ${confirm})`, async () => {
    const anchor = insertSeries(`moved, new rhythm${path}${confirm}`, '2090-01-01', []);
    if (confirm) await seriesPut(anchor, { recurrence_confirm: 1 });
    await openMonths('2090-03');
    await seriesPut(occurrenceOn(anchor, '2090-03-01'), { date: '2090-03-09' }, '');
    // Alle zwei Monate vom selben Starttag: der 1. Maerz liegt im neuen Raster.
    await seriesPut(anchor, { recurrence_interval_count: 2 }, path);
    await openMonths('2090-03');
    assert.deepEqual(occurrences(anchor).filter((/** @type {string} */ row) => row.startsWith('2090-03')), [`2090-03-09 -40 ${confirm ? 'offen' : 'gebucht'}`]);
  });

  test(`#3489: PUT /:id${path}: auf eine Faelligkeit verlegt, bleiben beide beim neuen Rhythmus`, async () => {
    const anchor = await waitingSeries(`onto a due day${path}`, '2090-03');
    await seriesPut(occurrenceOn(anchor, '2090-03-01'), { date: '2090-04-01' }, '');
    await seriesPut(anchor, { recurrence_interval_count: 3 }, path);
    assert.deepEqual(await datesBetween(anchor, '2090-03-01', '2090-04-30'), ['2090-04-01', '2090-04-01']);
  });

  test(`#3489: PUT /:id${path}: eine noch geschuldete Rate vor der bezahlten bleibt offen, der bezahlte Monat bekommt keine neue`, async () => {
    const anchor = await waitingSeries(`still owed${path}`, '2090-02', '2090-03');
    await call('PATCH', `/${occurrenceOn(anchor, '2090-03-01')}/confirm`, { body: {} });
    await seriesPut(anchor, { recurrence_interval: 'weekly' }, path);
    await openMonths('2090-02', '2090-03', '2090-04');
    assert.deepEqual(occurrences(anchor).slice(0, 3), ['2090-02-01 -40 offen', '2090-03-01 -40 gebucht', '2090-04-02 -40 offen']);
  });
}

test('#3489: eine verlegte offene Rate behaelt beim neuen Rhythmus Betrag und Zeitraum, auch spaeter', async () => {
  const anchor = await waitingSeries('hundred a month', '2090-02');
  await seriesPut(occurrenceOn(anchor, '2090-02-01'), { date: '2090-02-03' }, '');
  await seriesPut(anchor, { recurrence_interval: 'weekly', amount: -10 });
  await seriesPut(anchor, { amount: -12 });
  // 2090-01-01 ist ein Sonntag; im Februar steht nur die alte Monatsrate.
  await openMonths('2090-02', '2090-03');
  assert.deepEqual(occurrences(anchor).filter((/** @type {string} */ row) => row >= '2090-02').slice(0, 2),
    ['2090-02-03 -40 offen', '2090-03-05 -12 offen']);
});

for (const path of ['/series', '']) test(`#3489: PUT /:id${path}: zieht nur der Tag um, ist die verlegte Rate die des Monats`, async () => {
  const anchor = await waitingSeries(`moved, then the day${path}`, '2090-02');
  await seriesPut(occurrenceOn(anchor, '2090-02-01'), { date: '2090-02-03' }, '');
  // Zweimal: auch danach weiss sie noch, zu welchem Monat sie gehoert.
  await seriesPut(anchor, { start_date: '2090-01-15' });
  await seriesPut(anchor, { start_date: '2090-01-20' });
  assert.deepEqual(await datesBetween(anchor, '2090-02-01', '2090-03-31'), ['2090-02-03', '2090-03-20']);
});

test('#3489: eine verlegte Rate, nach dem Wechsel bezahlt, deckt nur ihren alten Monat', async () => {
  const anchor = await waitingSeries('paid after the change', '2090-02');
  const february = occurrenceOn(anchor, '2090-02-01');
  await seriesPut(february, { date: '2090-02-05' }, '');
  await seriesPut(anchor, { recurrence_interval: 'yearly' });
  await call('PATCH', `/${february}/confirm`, { body: {} });
  await seriesPut(february, { is_pending: 1 }, '');
  await call('PATCH', `/${february}/confirm`, { body: {} });
  await seriesPut(anchor, { recurrence_interval: 'monthly' });
  assert.deepEqual(await datesBetween(anchor, '2090-02-01', '2090-04-30'), ['2090-02-05', '2090-03-01', '2090-04-01']);
});

test('#3493: war das Enddatum schon vorbei, beginnt die Pause dort', async () => {
  const anchor = seriesSince('over long ago', dayFromNow(-70), 'weekly');
  db.prepare('UPDATE budget_series SET end_date = ? WHERE anchor_id = ?').run(dayFromNow(-40), anchor);
  await seriesPut(anchor, { is_recurring: 0 }, '');
  await seriesPut(anchor, { is_recurring: 1, end_date: null }, '');
  assert.deepEqual(await datesBetween(anchor, dayFromNow(-49), dayFromNow(7)), [-49, -42, 0, 7].map(dayFromNow));
});

test('#3493: vor dem Update beendet: abweichende Zahltage und ein alter Rhythmus sind kein Starttag', async () => {
  const paid = insertSeries('old, paid on other days', '2090-01-01', []);
  await openMonths('2090-02', '2090-03', '2090-04');
  for (const [due, day] of [['2090-02-01', '2090-02-05'], ['2090-03-01', '2090-03-03'], ['2090-04-01', '2090-04-02']]) {
    db.prepare('UPDATE budget_entries SET date = ? WHERE id = ?').run(day, occurrenceOn(paid, due));
  }
  endedOn(paid, null);
  await seriesPut(paid, { is_recurring: 1 }, '');
  assert.deepEqual(await datesBetween(paid, '2090-05-01', '2090-06-30'), ['2090-05-01', '2090-06-01']);

  const yearly = insertSeries('old, monthly turned yearly', '2090-01-01', []);
  await openMonths('2090-02', '2090-03', '2090-04');
  db.prepare("UPDATE budget_entries SET recurrence_interval = 'yearly' WHERE id = ?").run(yearly);
  endedOn(yearly, null);
  await seriesPut(yearly, { is_recurring: 1 }, '');
  assert.deepEqual(await datesBetween(yearly, '2090-05-01', '2091-05-31'), ['2091-01-01']);
});

test('#3493: vor dem Update beendet: kein vergangener Monat fuellt sich nach', async () => {
  const anchor = seriesSince('old, stays as it is', dayFromNow(-70), 'weekly');
  db.prepare(`INSERT INTO budget_entries (title, amount, category, date, recurrence_parent_id, created_by)
    SELECT title, amount, category, ?, id, created_by FROM budget_entries WHERE id = ?`).run(dayFromNow(-28), anchor);
  endedOn(anchor, null);
  await seriesPut(anchor, { is_recurring: 1 }, '');
  assert.deepEqual(await datesBetween(anchor, dayFromNow(-63), dayFromNow(7)), [-28, 0, 7].map(dayFromNow));
});

test('#3493: erste Buchung korrigiert und eine Pause: offene Monate davor kommen an ihrem alten Tag', async () => {
  const anchor = seriesSince('corrected and paused', dayFromNow(-70), 'weekly');
  await seriesPut(anchor, { date: dayFromNow(-68) }, '');
  endedOn(anchor, dayFromNow(-30));
  await seriesPut(anchor, { is_recurring: 1 }, '');
  assert.deepEqual(await datesBetween(anchor, dayFromNow(-49), dayFromNow(7)), [-49, -42, -35, 0, 7].map(dayFromNow));
});

test('#3489: was vor heute gebucht ist, haelt beim neuen Rhythmus nichts frei, auch einmal korrigiert', async () => {
  const today = todayKey(db);
  /** @type {Record<string, string>} */
  const first = {};
  for (const corrected of [false, true]) {
    const anchor = seriesSince(`booked long ago ${corrected}`, dayFromNow(-400), 'yearly');
    // Vor gut einem Monat faellig, einen Tag spaeter abgebucht; die Serie kennt keine Bestaetigung.
    const [due] = await datesBetween(anchor, dayFromNow(-45), dayFromNow(-25));
    if (corrected) await seriesPut(occurrenceOn(anchor, due), { date: shiftDateKey(due, 1) }, '');
    await seriesPut(anchor, { recurrence_interval: 'weekly' });
    first[String(corrected)] = (await datesBetween(anchor, today, dayFromNow(21)))[0];
  }
  assert.ok(first.false);
  assert.equal(first.true, first.false);
});

for (const gone of ['geloescht', 'vom Ende entfernt']) test(`#3489: die alte Rate ${gone}: ihr Zeitraum ist wieder frei`, async () => {
  const anchor = await waitingSeries(`frees its period ${gone}`, '2090-02');
  const february = occurrenceOn(anchor, '2090-02-01');
  await seriesPut(february, { date: '2090-02-03' }, '');
  await seriesPut(anchor, { recurrence_interval: 'weekly' });
  assert.deepEqual(await datesBetween(anchor, '2090-02-01', '2090-02-28'), ['2090-02-03']);
  if (gone === 'geloescht') {
    assert.ok((await call('DELETE', `/${february}`)).status < 300);
  } else {
    await seriesPut(anchor, { end_date: '2090-01-20' });
    await seriesPut(anchor, { end_date: null });
  }
  // 2090-01-01 ist ein Sonntag.
  assert.deepEqual(await datesBetween(anchor, '2090-02-01', '2090-02-28'), ['2090-02-05', '2090-02-12', '2090-02-19', '2090-02-26']);
});

test('#3489: eine offene Monatsrate steht auch fuer eine Jahresrate am selben Tag, wie eine bestaetigte', async () => {
  const anchor = await waitingSeries('monthly for yearly', '2090-02');
  await seriesPut(occurrenceOn(anchor, '2090-02-01'), { date: '2090-02-03' }, '');
  await seriesPut(anchor, { recurrence_interval: 'yearly', start_date: '2090-02-01', amount: -1200 });
  assert.deepEqual(await datesBetween(anchor, '2090-02-01', '2091-02-28'), ['2090-02-03', '2091-02-01']);
});

test('#3489: die alte Rate geloescht, kommt die des neuen Rhythmus am selben Tag', async () => {
  const anchor = await waitingSeries('delete for the new one', '2090-03');
  const march = occurrenceOn(anchor, '2090-03-01');
  await seriesPut(march, { date: '2090-03-03' }, '');
  await seriesPut(anchor, { recurrence_interval_count: 2, amount: -80 });
  await call('DELETE', `/${march}`);
  await openMonths('2090-03');
  assert.deepEqual(occurrences(anchor), ['2090-03-01 -80 offen']);
  // Eine gewoehnliche geloeschte Buchung bleibt dagegen weg.
  const again = await waitingSeries('deleted stays away', '2090-02');
  await call('DELETE', `/${occurrenceOn(again, '2090-02-01')}`);
  await openMonths('2090-02');
  assert.deepEqual(datesOf(again), []);
  const paid = await waitingSeries('paid and deleted', '2090-02');
  const id = occurrenceOn(paid, '2090-02-01');
  await call('PATCH', `/${id}/confirm`, { body: {} });
  await call('DELETE', `/${id}`);
  await openMonths('2090-02');
  assert.deepEqual(datesOf(paid), []);
});

test('#3489: der Starttag zieht in den Monat einer verlegten Rate: es bleibt bei einer', async () => {
  const anchor = seriesSince('start day into the month', dayFromNow(-100), 'monthly');
  await seriesPut(anchor, { recurrence_confirm: 1 });
  const day = (/** @type {number} */ n) => shiftDateKey(todayKey(db).slice(0, 7) + '-28', 34).slice(0, 8) + String(n).padStart(2, '0');
  await seriesPut(anchor, { start_date: day(1) });
  await openMonths(day(1).slice(0, 7));
  const rows = datesOf(anchor).filter((/** @type {string} */ d) => d.startsWith(day(1).slice(0, 7)));
  assert.deepEqual(rows, [day(1)]);
  await seriesPut(occurrenceOn(anchor, day(1)), { date: day(3) }, '');
  await seriesPut(anchor, { start_date: day(15) });
  assert.deepEqual(await datesBetween(anchor, day(1), day(28)), [day(3)]);
});

test('#3489: eine lange, nie geoeffnete Vergangenheit haelt den Server nicht an', async () => {
  const anchor = seriesSince('since 1700', '1700-01-01', 'weekly');
  const start = performance.now();
  await seriesPut(anchor, { recurrence_interval_count: 2 });
  // Gemessen 0,4 s; je Tag alle frueheren gelesen ein Vielfaches der Grenze.
  assert.ok(performance.now() - start < 4000, `${Math.round(performance.now() - start)} ms`);
  assert.ok(datesOf(anchor).length > 17000);
  db.prepare('DELETE FROM budget_entries WHERE id = ? OR recurrence_parent_id = ?').run(anchor, anchor);
});

test('#3489: am Ende des Kalenders kommt eine Serienaenderung zurueck', async () => {
  const anchor = insertSeries('end of the calendar', '9999-01-01', []);
  await seriesPut(anchor, { recurrence_confirm: 1 });
  await openMonths('9999-10', '9999-11');
  await seriesPut(occurrenceOn(anchor, '9999-11-01'), { date: '9999-11-03' }, '');
  await call('PATCH', `/${occurrenceOn(anchor, '9999-10-01')}/confirm`, { body: {} });
  // Der Zeitraum der verlegten reicht bis in den Dezember 9999.
  await seriesPut(anchor, { recurrence_interval: 'weekly' });
  await openMonths('9999-12');
  const december = datesOf(anchor).find((/** @type {string} */ d) => d >= '9999-12');
  await call('PATCH', `/${occurrenceOn(anchor, december)}/confirm`, { body: {} });
  // Und das neue Raster beginnt dort.
  await seriesPut(anchor, { recurrence_interval: 'yearly' });
  assert.match(gridFromOf(anchor), /^9999-12-/);
});

test('#3489: Tag und Rhythmus in einer Anfrage', async () => {
  const anchor = insertSeries('day and rhythm', '2090-01-15', []);
  await seriesPut(anchor, { recurrence_confirm: 1 });
  db.prepare("UPDATE budget_entries SET date = '2020-01-15' WHERE id = ?").run(anchor);
  await openMonths('2090-03');
  await call('PATCH', `/${occurrenceOn(anchor, '2090-03-15')}/confirm`, { body: {} });
  await seriesPut(anchor, { start_date: '2090-01-05', recurrence_interval: 'weekly' });
  await openMonths('2090-03', '2090-04');
  assert.deepEqual(datesOf(anchor).filter((/** @type {string} */ d) => d >= '2090-03' && d < '2090-04-25'), ['2090-03-15', '2090-04-20']);
});

test('#3489: vor dem Update Bestaetigtes kennt seinen Zeitraum nicht, dann gilt das Raster', async () => {
  const anchor = await waitingSeries('legacy confirmed', '2090-03');
  const march = occurrenceOn(anchor, '2090-03-01');
  await call('PATCH', `/${march}/confirm`, { body: {} });
  db.prepare('UPDATE budget_entries SET covers_until = NULL WHERE id = ?').run(march);
  await seriesPut(anchor, { recurrence_interval: 'weekly' });
  assert.equal(gridFromOf(anchor), '2090-04-01');
});

test('#3489: die ganze Serie oder die einzelne Buchung ausdruecklich loeschen geht weiter', async () => {
  const one = await confirmedSeries('delete-one');
  assert.equal((await call('DELETE', `/${one.february}`)).status, 204);
  assert.deepEqual(occurrences(one.anchor), ['2090-03-01 -40 offen']);
  const all = await confirmedSeries('delete-all');
  assert.equal((await call('DELETE', `/${all.anchor}/series`)).status, 204);
  assert.deepEqual(occurrences(all.anchor), []);
});

// ── #2403: blank title falls back to subcategory or category ────────────────

test('#2403: blank title falls back to localized subcategory label when one is given', async () => {
  const r = await call('POST', '/', { body: { title: '', amount: -5, category: 'food', subcategory: 'groceries', date: '2099-01-01' } });
  assert.equal(r.status, 201, 'created');
  assert.equal(r.body.data.title, 'Groceries'); // en locale label, not the key
});

test('#2403: blank title falls back to default subcategory label when no subcategory is given', async () => {
  // food's default subcategory is 'groceries'; blank title uses its localized label.
  const r = await call('POST', '/', { body: { title: '', amount: -5, category: 'food', date: '2099-01-02' } });
  assert.equal(r.status, 201, 'created');
  assert.equal(r.body.data.title, 'Groceries');
});

test('#2403: omitted title falls back to localized subcategory label', async () => {
  const r = await call('POST', '/', { body: { amount: -5, category: 'food', subcategory: 'groceries', date: '2099-01-03' } });
  assert.equal(r.status, 201, 'created');
  assert.equal(r.body.data.title, 'Groceries');
});

test('#2403: a provided title is stored as-is and not replaced by subcategory', async () => {
  const r = await call('POST', '/', { body: { title: 'Mein Titel', amount: -5, category: 'food', subcategory: 'groceries', date: '2099-01-04' } });
  assert.equal(r.status, 201, 'created');
  assert.equal(r.body.data.title, 'Mein Titel');
});

test('#2403: whitespace-only title falls back to localized subcategory label', async () => {
  const r = await call('POST', '/', { body: { title: '   ', amount: -5, category: 'food', subcategory: 'groceries', date: '2099-01-05' } });
  assert.equal(r.status, 201, 'created');
  assert.equal(r.body.data.title, 'Groceries');
});

test('#2403: blank title falls back to the category label when it has no subcategories', async () => {
  const made = await call('POST', '/categories', { body: { name: 'Probe2403' } });
  assert.equal(made.status, 201, 'category created');
  const key = made.body.data.key;
  const r = await call('POST', '/', { body: { title: '', amount: -5, category: key, date: '2099-01-06' } });
  assert.equal(r.status, 201, 'created');
  assert.equal(r.body.data.title, 'Probe2403');
});

test('#2403: blank title on PUT keeps the stored title unchanged', async () => {
  const { body: { data: created } } = await call('POST', '/', { body: { title: 'Lohn', amount: -5, category: 'food', subcategory: 'groceries', date: '2099-02-01' } });
  assert.equal(created?.id != null, true, 'entry created');
  const r = await call('PUT', `/${created.id}`, { body: { title: '' } });
  assert.equal(r.status, 200, 'updated');
  assert.equal(r.body.data.title, 'Lohn', 'stored title must not be overwritten by blank');
});

test('#2403: blank title on PUT /:id/series keeps the stored series title unchanged', async () => {
  const { body: { data: created } } = await call('POST', '/', { body: { title: 'Miete', amount: -900, category: 'housing', subcategory: 'rent_mortgage', date: '2099-03-01', is_recurring: true, recurrence_interval: 'monthly' } });
  assert.equal(created?.id != null, true, 'entry created');
  const r = await call('PUT', `/${created.id}/series`, { body: { title: '' } });
  assert.equal(r.status, 200, 'series updated');
  assert.equal(r.body.data.title, 'Miete', 'series title must not be overwritten by blank');
});

// ── #1742: "Diese Serie endet am ..." - nur das Ende, keine Werte ────────────

const keptValues = (/** @type {any} */ anchor) => db.prepare(
  'SELECT date, title, amount, is_pending FROM budget_entries WHERE recurrence_parent_id = ? ORDER BY date').all(anchor);

test('#1742: ein Aufruf mit nur end_date laesst die bleibenden Buchungen, wie sie sind', async () => {
  const anchor = insertSeries('nur-ende', '2090-01-01', ['2090-02-01', '2090-03-01', '2090-04-01']);
  db.prepare("UPDATE budget_entries SET amount = -55, title = 'von Hand', is_pending = 1 WHERE recurrence_parent_id = ? AND date = '2090-02-01'").run(anchor);
  db.prepare('UPDATE budget_entries SET amount = -41 WHERE id = ?').run(anchor);
  const r = await call('PUT', `/${anchor}/series`, { body: { end_date: '2090-03-01' } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.series.end_date, '2090-03-01');
  assert.deepEqual(keptValues(anchor), [
    { date: '2090-02-01', title: 'von Hand', amount: -55, is_pending: 1 },
    { date: '2090-03-01', title: 'nur-ende', amount: -40, is_pending: 0 },
  ]);
  assert.equal(db.prepare('SELECT amount FROM budget_entries WHERE id = ?').get(anchor).amount, -41, 'die erste Buchung behaelt ihren Betrag');
});

test('#1742: ein Ende an einer abgeschalteten Serie schreibt keine Buchung um und meldet series null', async () => {
  const anchor = insertSeries('abgeschaltet', '2090-01-01', ['2090-02-01']);
  await call('PUT', `/${anchor}`, { body: { is_recurring: 0 } });
  db.prepare("UPDATE budget_entries SET amount = -55 WHERE recurrence_parent_id = ?").run(anchor);
  const occurrence = db.prepare('SELECT id FROM budget_entries WHERE recurrence_parent_id = ?').get(anchor).id;
  const r = await call('PUT', `/${occurrence}/series`, { body: { end_date: '2090-01-15' } });
  assert.deepEqual([r.status, r.body.data.series], [200, null]);
  assert.deepEqual(keptValues(anchor).map((/** @type {any} */ e) => [e.date, e.amount]), [['2090-02-01', -55]]);
});

test('#1742: vom Vorkommen aus: der Endtag bleibt, spaeter verlaengert kommt jeder Monat genau einmal', async () => {
  const anchor = insertSeries('vom-vorkommen', '2090-01-01', ['2090-02-01', '2090-03-01', '2090-04-01']);
  const occurrence = db.prepare("SELECT id FROM budget_entries WHERE recurrence_parent_id = ? AND date = '2090-02-01'").get(anchor).id;
  await call('PUT', `/${occurrence}/series`, { body: { end_date: '2090-02-01' } });
  for (const month of ['2090-02', '2090-03', '2090-04']) await call('GET', `/?month=${month}`);
  assert.deepEqual(occurrenceDates(anchor), ['2090-02-01']);
  await call('PUT', `/${occurrence}/series`, { body: { end_date: null } });
  for (const month of ['2090-03', '2090-04', '2090-03', '2090-04']) await call('GET', `/?month=${month}`);
  assert.deepEqual(occurrenceDates(anchor), ['2090-02-01', '2090-03-01', '2090-04-01']);
});

test('#1742: ein Zeitraum in der Vergangenheit laesst sich anlegen und fuellt genau seine Monate', async () => {
  const r = await call('POST', '/', { body: { title: 'Premium alt', amount: -23.99, category: 'subscriptions', date: '2024-01-05',
    is_recurring: true, recurrence_interval: 'monthly', end_date: '2024-04-05' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  for (const month of ['2024-02', '2024-03', '2024-04', '2024-05', '2024-06']) await call('GET', `/?month=${month}`);
  assert.deepEqual(occurrenceDates(r.body.data.id), ['2024-02-05', '2024-03-05', '2024-04-05']);
});

test('#1742: Liste und Suche nennen das Ende auch am Vorkommen', async () => {
  const anchor = insertSeries('ende-am-vorkommen', '2090-01-01', ['2090-02-01']);
  await call('PUT', `/${anchor}/series`, { body: { end_date: '2090-06-01' } });
  const month = await call('GET', '/?month=2090-02');
  assert.equal(month.body.data.find((/** @type {any} */ e) => e.recurrence_parent_id === anchor).series_end_date, '2090-06-01');
  const search = await call('GET', '/?q=ende-am-vorkommen');
  assert.deepEqual([...new Set(search.body.data.map((/** @type {any} */ e) => e.series_end_date))], ['2090-06-01']);
});

test('#1742: das zweite Mitglied beendet keine fremde private Serie', async () => {
  setMode('personal');
  const anchor = insertSeries('privat-ende', '2090-01-01', ['2090-02-01', '2090-03-01']);
  db.prepare("UPDATE budget_entries SET visibility = 'private' WHERE id = ? OR recurrence_parent_id = ?").run(anchor, anchor);
  const occurrence = db.prepare('SELECT id FROM budget_entries WHERE recurrence_parent_id = ?').get(anchor).id;
  const r = await call('PUT', `/${occurrence}/series`, { as: { id: B, role: 'member' }, body: { end_date: '2090-02-01' } });
  assert.equal(r.status, 403);
  assert.equal(storedEnd(anchor), null);
  assert.deepEqual(occurrenceDates(anchor), ['2090-02-01', '2090-03-01']);
});

for (const [name, end, expected] of [
  ['am Termin', '2090-03-15', ['2090-02-15', '2090-03-15']],
  ['einen Tag davor', '2090-03-14', ['2090-02-15']],
  ['einen Tag danach', '2090-03-16', ['2090-02-15', '2090-03-15']],
]) {
  test(`#1742: Ende ${name}: erzeugte und kuenftige Monate halten dasselbe`, async () => {
    const anchor = insertSeries(`grenze-${end}`, '2090-01-15', ['2090-02-15', '2090-03-15']);
    await call('PUT', `/${anchor}/series`, { body: { end_date: end } });
    for (const month of ['2090-02', '2090-03', '2090-04']) await call('GET', `/?month=${month}`);
    assert.deepEqual(occurrenceDates(anchor), expected);
  });
}

test('#1742: Monatsende: eine Serie am 31. endet am letzten Februartag mit diesem, einen Tag frueher ohne ihn', async () => {
  for (const [end, expected] of /** @type {Array<[string, string[]]>} */ ([['2090-02-28', ['2090-02-28']], ['2090-02-27', []], ['2090-04-30', ['2090-02-28', '2090-03-31', '2090-04-30']]])) {
    const anchor = insertSeries(`ultimo-${end}`, '2090-01-31', []);
    await call('PUT', `/${anchor}/series`, { body: { end_date: end } });
    for (const month of ['2090-02', '2090-03', '2090-04', '2090-05']) await call('GET', `/?month=${month}`);
    assert.deepEqual(occurrenceDates(anchor), expected, end);
  }
});

test('#1742: Uebersicht und Export zaehlen nach dem Ende nichts mehr; eine Serie ohne Ende laeuft weiter', async () => {
  const ended = insertSeries('summe-mit-ende', '2095-01-10', []);
  const open = insertSeries('summe-ohne-ende', '2095-01-10', []);
  for (const month of ['2095-02', '2095-03']) await call('GET', `/?month=${month}`);
  const total = async (/** @type {string} */ month) => (await call('GET', `/summary?month=${month}`)).body.data.expenses;
  const before = await total('2095-03');
  await call('PUT', `/${ended}/series`, { body: { end_date: '2095-02-10' } });
  await call('GET', '/?month=2095-03');
  assert.equal(Math.abs(before - await total('2095-03')), 40);
  const csv = (await call('GET', '/export?month=2095-03')).text;
  assert.ok(!csv.includes('summe-mit-ende'), csv);
  assert.ok(csv.includes('summe-ohne-ende'), csv);
  assert.deepEqual(occurrenceDates(open), ['2095-02-10', '2095-03-10']);
  assert.equal(storedEnd(open), null);
});
