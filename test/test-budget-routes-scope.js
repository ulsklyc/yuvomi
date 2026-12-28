/**
 * Test: Budget-Routen im Personal-Modus (#476/#505)
 * Zweck: End-to-End über den echten Router — Default-Sichtbarkeit, Lese-Scope
 *        (mine/household), 403-Gates für fremde Einträge. Kein Admin-Bypass.
 * Ausführen: node --test test/test-budget-routes-scope.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createBudgetApp } from './budget-app.js';

const dbmod = await import('../server/db.js');
const db = dbmod.get();

// Zwei Mitglieder + ein Admin.
const A = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('a','A','x','member')`).run().lastInsertRowid;
const B = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('b','B','x','member')`).run().lastInsertRowid;
const ADMIN = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('admin','Admin','x','admin')`).run().lastInsertRowid;

function setMode(mode) {
  db.prepare(`INSERT INTO sync_config (key, value) VALUES ('budget_mode', ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(mode);
}

let actor = { id: A, role: 'member' };
async function startApp() {
  // At their real prefix with the central error handler (#2810): validateRequest()
  // finds its operation by the mount and answers through next(err).
  const app = await createBudgetApp({
    mount: ['budget'],
    auth: (req, _res, next) => { req.authUserId = actor.id; req.authRole = actor.role; req.session = { userId: actor.id }; next(); },
  });
  return new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve({
      baseUrl: `http://127.0.0.1:${s.address().port}/api/v1/budget`,
      close: () => new Promise((r) => s.close(r)),
    }));
  });
}

const MONTH = '2026-05';
async function createEntry(app, as, body) {
  actor = as;
  const res = await fetch(`${app.baseUrl}/`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: body.title, amount: -10, date: `${MONTH}-10`, ...body }),
  });
  return res;
}
async function listIds(app, as, scope) {
  actor = as;
  const q = scope ? `&scope=${scope}` : '';
  const res = await fetch(`${app.baseUrl}/?month=${MONTH}${q}`);
  const body = await res.json();
  return body.data.map((e) => ({ id: e.id, title: e.title, visibility: e.visibility, owner_id: e.owner_id }));
}

test('personal-Modus: neue Einträge sind default privat', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    const res = await createEntry(app, { id: A, role: 'member' }, { title: 'A default' });
    const body = await res.json();
    assert.equal(res.status, 201);
    assert.equal(body.data.visibility, 'private');
    assert.equal(body.data.owner_id, A);
  } finally { await app.close(); }
});

test('personal-Modus: B sieht A privat NICHT, aber A geteilt', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    const priv = await (await createEntry(app, { id: A, role: 'member' }, { title: 'A priv', visibility: 'private' })).json();
    const shared = await (await createEntry(app, { id: A, role: 'member' }, { title: 'A shared', visibility: 'shared' })).json();

    // B in Haushalts-Ansicht: nur der geteilte Topf.
    const bHousehold = await listIds(app, { id: B, role: 'member' }, 'household');
    const bTitles = bHousehold.map((e) => e.title);
    assert.ok(bTitles.includes('A shared'), 'B sieht geteilt');
    assert.ok(!bTitles.includes('A priv'), 'B sieht A privat nicht');

    // Admin ebenfalls kein Zugriff auf A privat (kein Bypass).
    const adminHousehold = await listIds(app, { id: ADMIN, role: 'admin' }, 'household');
    assert.ok(!adminHousehold.map((e) => e.title).includes('A priv'), 'Admin sieht A privat nicht');

    // A in Mein-Ansicht: beide eigenen.
    const aMine = await listIds(app, { id: A, role: 'member' }, 'mine');
    const aTitles = aMine.map((e) => e.title);
    assert.ok(aTitles.includes('A priv') && aTitles.includes('A shared'), JSON.stringify(aTitles));

    void priv; void shared;
  } finally { await app.close(); }
});

test('personal-Modus: B darf A-Eintrag nicht ändern/löschen (403)', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    const entry = await (await createEntry(app, { id: A, role: 'member' }, { title: 'A own', visibility: 'shared' })).json();
    const eid = entry.data.id;

    actor = { id: B, role: 'member' };
    const put = await fetch(`${app.baseUrl}/${eid}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'hijack' }),
    });
    assert.equal(put.status, 403, 'B darf nicht bearbeiten');

    const del = await fetch(`${app.baseUrl}/${eid}`, { method: 'DELETE' });
    assert.equal(del.status, 403, 'B darf nicht löschen');

    // Admin ebenfalls nicht (kein Bypass): A privat.
    const priv = await (await createEntry(app, { id: A, role: 'member' }, { title: 'A secret', visibility: 'private' })).json();
    actor = { id: ADMIN, role: 'admin' };
    const adminDel = await fetch(`${app.baseUrl}/${priv.data.id}`, { method: 'DELETE' });
    assert.equal(adminDel.status, 403, 'Admin darf A privat nicht löschen');
  } finally { await app.close(); }
});

test('shared-Modus: B sieht und bearbeitet A-Eintrag (Altverhalten)', async () => {
  setMode('shared');
  const app = await startApp();
  try {
    const entry = await (await createEntry(app, { id: A, role: 'member' }, { title: 'shared-mode' })).json();
    const list = await listIds(app, { id: B, role: 'member' });
    assert.ok(list.map((e) => e.title).includes('shared-mode'), 'B sieht im shared-Modus');

    actor = { id: B, role: 'member' };
    const put = await fetch(`${app.baseUrl}/${entry.data.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'edited' }),
    });
    assert.equal(put.status, 200, 'B darf im shared-Modus bearbeiten');
  } finally { await app.close(); }
});

// ============================================================
// Dritte Stufe: Betrag zaehlt, Zweck bleibt privat (#659)
//
// Diese Tests gehen bewusst ueber die ROUTEN und nicht ueber die Helfer aus
// server/authorize/rows/budget.ts. Deren Suite pruefen die SQL-Fragmente und die
// Maskierungsfunktion isoliert - waere das alles, bliebe ein Lesepfad, dem
// jemand die Maskierung wieder herausnimmt, gruen. Die Maske muss dort sitzen,
// wo die Antwort das Haus verlaesst.
// ============================================================

/** Legt eine fremde 'shared_amount'-Buchung von A an und gibt ihre Antwort zurueck. */
async function createAmountOnly(app, title = 'A Skin', extra = {}) {
  return (await createEntry(app, { id: A, role: 'member' }, {
    title, visibility: 'shared_amount', category: 'leisure', amount: -25, ...extra,
  })).json();
}

/* Die Tests unten fragen als B/Admin IMMER mit scope=household. Ohne den
 * Parameter steht der Ansichts-Filter auf 'mine' (owner_id = ich), und dann
 * fehlt eine fremde Buchung voellig zu Recht - unabhaengig von ihrer Stufe.
 * Der Kontostand ist die Ausnahme: er ist ungescoped, weil ein Saldo nicht
 * davon abhaengen darf, welche Ansicht gerade offen ist.
 *
 * Alle Tests teilen EINE In-Memory-DB, Eintraege frueherer Tests bleiben also
 * liegen. Deshalb wird hier nach dem TITEL gesucht und nicht nach der Stufe. */
const byId = (rows, id) => rows.find((e) => e.id === id);

test('#659 personal: POST nimmt shared_amount an', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    const created = await createAmountOnly(app);
    assert.equal(created.data.visibility, 'shared_amount');
    assert.equal(created.data.owner_id, A);
  } finally { await app.close(); }
});

test('#659 personal: B sieht die Zeile, aber nicht ihren Zweck', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    const created = await createAmountOnly(app, 'Overwatch-Skin');

    actor = { id: B, role: 'member' };
    const body = await (await fetch(`${app.baseUrl}/?month=${MONTH}&scope=household`)).json();
    const row = byId(body.data, created.data.id);
    assert.ok(row, 'die Zeile muss in der Liste stehen - sonst passt der Saldo nicht dazu');
    assert.equal(row.amount, -25, 'der Betrag ist der Grund, warum die Zeile dasteht');
    assert.equal(row.date, `${MONTH}-10`, 'das Datum bleibt');
    assert.equal(row.details_hidden, true, 'Flag fuer die Oberflaeche');
    assert.equal(row.title, '', 'kein Titel');
    assert.equal(row.category, '__private__', 'Sammel-Bucket statt echter Kategorie');
    assert.equal(row.subcategory, '', 'keine Unterkategorie');
    assert.equal(row.attachments, undefined, 'Belege verraten den Zweck genauso');
    assert.ok(!JSON.stringify(row).includes('Overwatch'), 'kein Rest des Titels irgendwo in der Antwort');
  } finally { await app.close(); }
});

test('#659 personal: A sieht den eigenen Eintrag unveraendert', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    const created = await createAmountOnly(app, 'Nur fuer A');
    const row = byId(await listIds(app, { id: A, role: 'member' }, 'mine'), created.data.id);
    assert.equal(row.title, 'Nur fuer A', 'der Eigentuemer sieht seinen Titel');
  } finally { await app.close(); }
});

test('#659 personal: Admin bekommt keinen Bypass auf den Zweck', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    const created = await createAmountOnly(app, 'Admin darf das nicht lesen');
    actor = { id: ADMIN, role: 'admin' };
    const body = await (await fetch(`${app.baseUrl}/?month=${MONTH}&scope=household`)).json();
    const row = byId(body.data, created.data.id);
    assert.ok(row, 'der Betrag zaehlt auch fuer den Admin');
    assert.equal(row.title, '', 'aber der Titel bleibt zu');
  } finally { await app.close(); }
});

test('#659 personal: die Kategorie-Aufschluesselung verraet den Zweck nicht', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    // Gemessen wird das DELTA, nicht der Absolutwert: alle Tests teilen eine
    // In-Memory-DB, im Bucket liegen also auch die Buchungen der Tests davor.
    const summaryFor = async (who) => {
      actor = who;
      return (await (await fetch(`${app.baseUrl}/summary?month=${MONTH}&scope=household`)).json()).data;
    };
    const asB = { id: B, role: 'member' };
    const before = await summaryFor(asB);
    const bucketBefore = before.byCategory.find((c) => c.category === '__private__')?.total ?? 0;
    const leisureBefore = before.byCategory.find((c) => c.category === 'leisure')?.total ?? 0;

    await createAmountOnly(app, 'Skin', { category: 'leisure' });
    // ENTSCHEIDEND: ein SICHTBARER Eintrag DERSELBEN Kategorie daneben. Ohne ihn
    // enthaelt 'leisure' nur die maskierte Buchung, und dann sieht ein falsches
    // `GROUP BY category` (echte Spalte schlaegt Output-Alias) genauso aus wie
    // das richtige `GROUP BY 1` - die Gegenprobe blieb an dieser Stelle gruen.
    await createEntry(app, { id: B, role: 'member' }, {
      title: 'B Kino', visibility: 'shared', category: 'leisure', amount: -7,
    });

    const after = await summaryFor(asB);
    const bucket = after.byCategory.find((c) => c.category === '__private__');
    assert.ok(bucket, 'fremdes shared_amount braucht einen eigenen Sammel-Bucket');
    assert.equal(Math.round((bucket.total - bucketBefore) * 100), -2500,
      'der Betrag muss im Sammel-Bucket ankommen');
    const leisureAfter = after.byCategory.find((c) => c.category === 'leisure')?.total ?? 0;
    assert.equal(Math.round((leisureAfter - leisureBefore) * 100), -700,
      'leisure darf sich NUR um die sichtbare Buchung bewegen - kaeme der maskierte '
      + 'Betrag hier an, waere der Zweck verraten');
    // Die Aufschluesselung muss die Gesamtsumme ergeben, sonst wirkt die Uebersicht falsch.
    const sum = after.byCategory.reduce((acc, c) => acc + c.total, 0);
    assert.equal(Math.round(sum * 100), Math.round(after.balance * 100),
      'Summe der Kategorien muss den Saldo ergeben');
  } finally { await app.close(); }
});

test('#659 personal: auch die Statistik nutzt den Sammel-Bucket', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    await createAmountOnly(app, 'Skin', { category: 'leisure' });

    actor = { id: B, role: 'member' };
    const stats = await (await fetch(`${app.baseUrl}/stats?range=month&anchor=${MONTH}-10&scope=household`)).json();
    const cats = stats.data.byCategory;
    assert.ok(cats.some((c) => c.category === '__private__'), 'Statistik braucht den Bucket ebenso');
    assert.ok(!cats.some((c) => c.category === 'leisure' && c.total === -25),
      'die echte Kategorie darf auch hier nichts ausweisen');
  } finally { await app.close(); }
});

test('#659 personal: der CSV-Export ist maskiert', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    await createAmountOnly(app, 'Overwatch-Skin', { category: 'leisure' });

    actor = { id: B, role: 'member' };
    const csv = await (await fetch(`${app.baseUrl}/export?month=${MONTH}&scope=household`)).text();
    assert.ok(!csv.includes('Overwatch'), 'der Export waere sonst der bequemste Weg an den Zweck');

    // Zeilengenau pruefen, nicht ueber die ganze Datei: 'leisure' steht dort
    // legitim, sobald irgendeine SICHTBARE Buchung diese Kategorie hat.
    const masked = csv.split('\n').filter((l) => l.includes('Private entry'));
    assert.ok(masked.length, 'die Zeile bleibt drin, mit Platzhalter');
    for (const line of masked) {
      assert.ok(!line.includes('leisure'), `Kategorie im Export geleakt: ${line}`);
      assert.ok(line.includes('Private'), 'die Kategoriespalte traegt den Platzhalter');
      assert.ok(line.includes('-25.00'), `Betrag fehlt in der maskierten Zeile: ${line}`);
    }
  } finally { await app.close(); }
});

test('#659 personal: A sieht im eigenen Export den vollen Titel', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    await createAmountOnly(app, 'Overwatch-Skin');
    actor = { id: A, role: 'member' };
    const csv = await (await fetch(`${app.baseUrl}/export?month=${MONTH}&scope=mine`)).text();
    assert.ok(csv.includes('Overwatch-Skin'), 'der Eigentuemer exportiert seine eigenen Daten voll');
  } finally { await app.close(); }
});

test('#659 personal: der Betrag landet im Kontostand der anderen', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    // Genau die Zahl, um die es in #659 geht: der Saldo eines geteilten Kontos.
    const acc = db.prepare(`INSERT INTO budget_accounts (name, type, starting_balance, created_by)
                            VALUES ('Giro', 'checking', 100, ?)`).run(A).lastInsertRowid;
    await createAmountOnly(app, 'Skin', { account_id: Number(acc), date: '2020-01-05' });

    actor = { id: B, role: 'member' };
    const accounts = await (await fetch(`${app.baseUrl}/accounts`)).json();
    const giro = accounts.data.accounts.find((a) => a.id === Number(acc));
    assert.equal(giro.current_balance, 75, 'der fremde shared_amount-Betrag muss den Saldo mindern');
    assert.equal(giro.entry_count, 1, 'und die Zeile zaehlt mit, sie ist ja sichtbar');
  } finally { await app.close(); }
});

test('#659 shared-Modus: keine Maskierung (Altverhalten)', async () => {
  setMode('shared');
  const app = await startApp();
  try {
    const created = await createAmountOnly(app, 'Sichtbar im Altmodus');
    const row = byId(await listIds(app, { id: B, role: 'member' }), created.data.id);
    assert.equal(row.title, 'Sichtbar im Altmodus', 'im shared-Modus wird nie maskiert');
  } finally { await app.close(); }
});

test('#659 personal: das Inventar behandelt shared_amount wie privat', async () => {
  // Andere Achse als der Kontostand: eine Verknuepfung zwischen Buchung und
  // Gegenstand IST eine Aussage darueber, wofuer das Geld war. Hier fehlt auch
  // keine Summe, wenn die Buchung wegbleibt - also bleibt sie ganz weg.
  setMode('personal');
  const app = await startApp();
  try {
    const created = await createAmountOnly(app, 'Konsole heimlich');
    const shared = await (await createEntry(app, { id: A, role: 'member' }, {
      title: 'A offen', visibility: 'shared', amount: -30,
    })).json();

    const { visibleEntry } = await import('../server/routes/inventory/entry-links.js');
    // Der Betrachter wie aus `budgetViewer(req)`: mit Budgetrecht, damit hier
    // allein die Sichtbarkeitsregel urteilt.
    const asViewer = (userId) => ({ userId, readsBudget: true });
    assert.equal(visibleEntry(created.data.id, asViewer(B)), undefined,
      'B darf die shared_amount-Buchung im Inventar nicht sehen');
    assert.ok(visibleEntry(shared.data.id, asViewer(B)), 'eine echt geteilte Buchung schon');
    assert.ok(visibleEntry(created.data.id, asViewer(A)), 'der Eigentuemer sieht seine eigene');
  } finally { await app.close(); }
});

// ============================================================
// Filter auf die maskierte Sicht (#659). Ein Filter, der die ECHTE Spalte
// prueft und erst danach maskiert, verraet den Zweck ueber die Treffermenge:
// die Zeile selbst traegt dann '__private__', aber sie steht genau in der
// Antwort auf die Frage nach ihrer echten Kategorie. Filter muessen deshalb
// dieselbe Sicht sehen, die die Antwort zeigt.
// ============================================================

test('#659 personal: der Kategorie-Filter der Liste verraet den Zweck nicht', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    const hidden = await createAmountOnly(app, 'Taxi heimlich', { category: 'transport' });
    // Eine SICHTBARE Buchung derselben Kategorie daneben: ohne sie bestuende
    // ein Filter, der schlicht gar nichts liefert, diesen Test auch.
    const visible = await (await createEntry(app, { id: B, role: 'member' }, {
      title: 'B Bus', visibility: 'shared', category: 'transport', amount: -3,
    })).json();

    actor = { id: B, role: 'member' };
    const list = async (category) =>
      (await (await fetch(`${app.baseUrl}/?month=${MONTH}&scope=household&category=${category}`)).json()).data;

    const transport = await list('transport');
    assert.ok(byId(transport, visible.data.id), 'die sichtbare transport-Buchung bleibt im Filter');
    assert.equal(byId(transport, hidden.data.id), undefined,
      'die fremde nur-Betrag-Buchung darf unter ihrer echten Kategorie NICHT auftauchen');
    for (const row of transport) {
      assert.notEqual(row.details_hidden, true, 'ein Filter nach transport liefert nichts Maskiertes');
    }

    const pot = await list('__private__');
    const row = byId(pot, hidden.data.id);
    assert.ok(row, 'unter dem Sammel-Bucket steht sie - symmetrisch zur Summary');
    assert.equal(row.details_hidden, true);
    assert.equal(byId(pot, visible.data.id), undefined, 'der Sammel-Bucket enthaelt nur Maskiertes');
  } finally { await app.close(); }
});

test('#659 personal: der Eigentuemer filtert seine Buchung unter der echten Kategorie', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    const own = await createAmountOnly(app, 'Taxi eigen', { category: 'transport' });
    actor = { id: A, role: 'member' };
    const mine = (await (await fetch(`${app.baseUrl}/?month=${MONTH}&scope=mine&category=transport`)).json()).data;
    assert.ok(byId(mine, own.data.id), 'fuer A ist nichts maskiert, also filtert A nach der echten Kategorie');
    const pot = (await (await fetch(`${app.baseUrl}/?month=${MONTH}&scope=mine&category=__private__`)).json()).data;
    assert.equal(byId(pot, own.data.id), undefined, 'die eigene Buchung liegt fuer A nie im Sammel-Bucket');
  } finally { await app.close(); }
});

test('#659 shared-Modus: der Kategorie-Filter bleibt beim Altverhalten', async () => {
  setMode('shared');
  const app = await startApp();
  try {
    const created = await createAmountOnly(app, 'Taxi Altmodus', { category: 'transport' });
    actor = { id: B, role: 'member' };
    const rows = (await (await fetch(`${app.baseUrl}/?month=${MONTH}&category=transport`)).json()).data;
    assert.ok(byId(rows, created.data.id), 'im shared-Modus wird nie maskiert, also auch nicht gefiltert');
  } finally { await app.close(); }
});

test('#659 personal: eine maskierte Darlehensrate verraet ihr Darlehen nicht', async () => {
  // Eine Rate ist eine Verknuepfung wie ein Beleg: sie sagt, WOFUER das Geld
  // war. Die Rate erbt die Stufe des Darlehens, laesst sich aber einzeln auf
  // 'shared_amount' stellen - dann darf weder die Zeile den Darlehenstitel
  // tragen noch der Darlehens-Drilldown sie als Treffer liefern.
  setMode('personal');
  const app = await startApp();
  try {
    actor = { id: A, role: 'member' };
    const post = (path, body, method = 'POST') => fetch(`${app.baseUrl}${path}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const loan = await (await post('/loans', {
      title: 'Kredit Zahnspange', borrower: 'Bank Geheim', total_amount: 300,
      installment_count: 3, start_month: MONTH, visibility: 'private',
    })).json();
    assert.ok(loan.data?.id, `Darlehen angelegt: ${JSON.stringify(loan)}`);
    const pay = await (await post(`/loans/${loan.data.id}/payments`, { paid_date: `${MONTH}-12` })).json();
    const entryId = pay.data?.payment?.budget_entry_id ?? pay.data?.budget_entry_id
      ?? db.prepare('SELECT budget_entry_id FROM budget_loan_payments WHERE loan_id = ?').get(loan.data.id)?.budget_entry_id;
    assert.ok(entryId, `Rate hat eine Buchung: ${JSON.stringify(pay)}`);
    const put = await post(`/${entryId}`, { visibility: 'shared_amount' }, 'PUT');
    assert.equal(put.status, 200, 'A darf die eigene Rate auf nur-Betrag stellen');

    actor = { id: B, role: 'member' };
    const rows = (await (await fetch(`${app.baseUrl}/?month=${MONTH}&scope=household`)).json()).data;
    const row = byId(rows, entryId);
    assert.ok(row, 'der Betrag zaehlt fuer B mit, die Zeile steht also da');
    assert.equal(row.details_hidden, true);
    const text = JSON.stringify(row);
    assert.ok(!text.includes('Zahnspange') && !text.includes('Bank Geheim'),
      `Darlehenstitel/-partner geleakt: ${text}`);
    assert.equal(row.loan_id, undefined, 'auch die Darlehens-ID ist eine Verknuepfung');

    const drill = (await (await fetch(`${app.baseUrl}/?loan_id=${loan.data.id}`)).json()).data;
    assert.equal(byId(drill, entryId), undefined,
      'der Darlehens-Drilldown darf die maskierte Rate nicht als Treffer liefern');

    actor = { id: A, role: 'member' };
    const ownDrill = (await (await fetch(`${app.baseUrl}/?loan_id=${loan.data.id}`)).json()).data;
    const ownRow = byId(ownDrill, entryId);
    assert.ok(ownRow, 'A sieht die eigene Rate im Drilldown');
    assert.equal(ownRow.loan_title, 'Kredit Zahnspange', 'fuer A bleibt die Verknuepfung stehen');
  } finally { await app.close(); }
});

test('#659 personal: der Budgetplan rechnet gegen das, was der Betrachter sieht', async () => {
  // Plan-vs-Ist folgt derselben Regel wie Summary und Uebersicht: fremde
  // private Buchungen zaehlen gar nicht, fremde 'shared_amount'-Betraege nur im
  // Sammel-Bucket - der hat keinen Plan, fliesst also nur in Einnahmen und
  // Saldo des Sparziels. Eigener Monat, damit fruehere Tests nicht mitzaehlen.
  setMode('personal');
  const PLAN_MONTH = '2031-03';
  db.prepare(`INSERT INTO budget_plans (category, amount) VALUES ('leisure', 100), ('__savings__', 50)
              ON CONFLICT(category) DO UPDATE SET amount = excluded.amount`).run();
  const app = await startApp();
  try {
    const plansFor = async (who, scope) => {
      actor = who;
      const q = scope ? `&scope=${scope}` : '';
      return (await (await fetch(`${app.baseUrl}/plans?month=${PLAN_MONTH}${q}`)).json()).data;
    };
    const asB = { id: B, role: 'member' };
    const date = `${PLAN_MONTH}-04`;
    await createEntry(app, { id: A, role: 'member' }, { title: 'A privat', visibility: 'private', category: 'leisure', amount: -40, date });
    await createEntry(app, { id: A, role: 'member' }, { title: 'A nur Betrag', visibility: 'shared_amount', category: 'leisure', amount: -25, date });
    await createEntry(app, { id: B, role: 'member' }, { title: 'B Kino', visibility: 'shared', category: 'leisure', amount: -7, date });
    await createEntry(app, { id: B, role: 'member' }, { title: 'B Lohn', visibility: 'shared', category: 'Erwerbseinkommen', amount: 200, date });

    const household = await plansFor(asB, 'household');
    const leisure = household.plans.find((p) => p.category === 'leisure');
    assert.equal(leisure.actual, 7,
      'nur die sichtbare Buchung zaehlt unter leisure - weder A privat (40) noch A nur-Betrag (25)');
    assert.ok(!household.plans.some((p) => p.category === '__private__'), 'der Sammel-Bucket hat keinen Plan');
    assert.equal(household.savings.income, 200, 'Einnahmen ohne fremde private');
    assert.equal(household.savings.actual, 200 - 7 - 25,
      'der Saldo enthaelt den nur-Betrag-Abfluss, aber nicht die fremde private Buchung');

    const mine = await plansFor(asB, 'mine');
    assert.equal(mine.plans.find((p) => p.category === 'leisure').actual, 7, 'Mein Budget: nur Bs Buchung');
    assert.equal(mine.savings.actual, 193);

    const ownerView = await plansFor({ id: A, role: 'member' }, 'mine');
    assert.equal(ownerView.plans.find((p) => p.category === 'leisure').actual, 65,
      'A sieht die eigenen Buchungen unter ihrer echten Kategorie, auch die private');

    setMode('shared');
    const legacy = await plansFor(asB);
    assert.equal(legacy.plans.find((p) => p.category === 'leisure').actual, 72, 'shared-Modus: alles zaehlt wie bisher');
    assert.equal(legacy.savings.actual, 128);
  } finally {
    setMode('personal');
    db.prepare(`DELETE FROM budget_plans WHERE category IN ('leisure', '__savings__')`).run();
    await app.close();
  }
});

// --- #3924: the start day of a series, for "End this series on..." -----------

/**
 * @param {{ baseUrl: string }} app
 * @param {{ id: number | bigint, role: string }} as
 * @param {string} method
 * @param {string} path
 * @param {Record<string, unknown>} [body]
 */
const send = async (app, as, method, path, body) => {
  actor = as;
  const res = await fetch(`${app.baseUrl}${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
/**
 * @param {{ baseUrl: string }} app
 * @param {{ id: number | bigint, role: string }} as
 * @param {string} month
 * @param {number} id
 */
const row = async (app, as, month, id) => (await send(app, as, 'GET', `/?month=${month}&scope=household`))
  .body.data.find((/** @type {{ id: number }} */ e) => e.id === id);

test('#3924: eine vorverlegte erste Buchung traegt den Starttag der Serie', async () => {
  setMode('shared');
  const app = await startApp();
  try {
    const as = { id: A, role: 'member' };
    const { id } = (await send(app, as, 'POST', '/', { title: 'Rent #3924', amount: -10, date: '2090-01-05', is_recurring: true })).body.data;
    assert.equal((await send(app, as, 'PUT', `/${id}`, { date: '2090-01-03' })).status, 200);

    const listed = await row(app, as, '2090-01', id);
    assert.equal(listed.date, '2090-01-03');
    assert.equal(listed.series_start_date, '2090-01-05');
    const found = (await send(app, as, 'GET', '/?q=Rent%20%233924')).body.data.find((/** @type {{ id: number }} */ e) => e.id === id);
    assert.equal(found.series_start_date, '2090-01-05');

    const tooEarly = await send(app, as, 'PUT', `/${id}/series`, { end_date: '2090-01-03' });
    assert.equal(tooEarly.body.reason, 'series_end_before_start');
    assert.equal((await send(app, as, 'PUT', `/${id}/series`, { end_date: listed.series_start_date })).status, 200);
  } finally { await app.close(); }
});

test('#3924 personal: der Starttag folgt der ersten Buchung - fremd privat oder maskiert bleibt er weg', async () => {
  setMode('personal');
  const app = await startApp();
  try {
    const a = { id: A, role: 'member' };
    const b = { id: B, role: 'member' };
    for (const [visibility, month] of [['private', '2091-01'], ['shared_amount', '2092-01'], ['shared', '2093-01']]) {
      const anchor = (await send(app, a, 'POST', '/', { title: visibility, amount: -10, date: `${month}-05`, is_recurring: true, visibility: 'shared' })).body.data.id;
      const next = `${month.slice(0, 4)}-02`;
      const occurrence = (await send(app, a, 'GET', `/?month=${next}`)).body.data.find((/** @type {{ recurrence_parent_id: number }} */ e) => e.recurrence_parent_id === anchor).id;
      // Only the first entry changes; the occurrence stays shared and readable for B.
      assert.equal((await send(app, a, 'PUT', `/${anchor}`, { visibility })).status, 200);
      db.prepare(`UPDATE budget_entries SET visibility = 'shared' WHERE id = ?`).run(occurrence);

      const seen = await row(app, b, next, occurrence);
      assert.equal(seen.series_start_date ?? null, visibility === 'shared' ? `${month}-05` : null, visibility);
      assert.equal((await row(app, a, next, occurrence)).series_start_date, `${month}-05`, `owner, ${visibility}`);
      // The occurrence itself masked: it says nothing of its series, whatever the first entry shows.
      db.prepare(`UPDATE budget_entries SET visibility = 'shared_amount' WHERE id = ?`).run(occurrence);
      assert.equal((await row(app, b, next, occurrence)).series_start_date ?? null, null, `masked, ${visibility}`);
    }
  } finally { await app.close(); }
});
