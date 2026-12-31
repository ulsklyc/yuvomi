/**
 * Test: Budgetplan (geplantes/geschätztes Budget, Discussion #468)
 * Deckt ab: computePlanProgress (Plan vs. Ist + Sparziel), GET/PUT/DELETE /budget/plans,
 * Validierung (Kategorie, Positivbetrag), Sparziel-Sentinel, Routen-Reihenfolge vor /:id.
 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import os from 'node:os';
import path from 'node:path';
import { createBudgetApp } from './budget-app.js';

import { freshTestDbPath } from './tmp-db.js';
freshTestDbPath('budget-plans');
process.env.SESSION_SECRET = 'budget-plans-test-session-secret-32-bytes';

const db = await import('../server/db.js');
const budget = await import('../server/routes/budget.js');
const { computePlanProgress, BUDGET_SAVINGS_KEY } = budget;

let passed = 0;
const test = async (name, fn) => { try { await fn(); console.log(`  ✓ ${name}`); passed++; } catch (e) { console.log(`  ✗ ${name}: ${e.message}`); process.exitCode = 1; } };

const database = db.get();
// Das Urteil (over/met) liefert computePlanProgress nur fuer den LAUFENDEN Monat (#1005),
// also laeuft die Suite darauf - sonst pruefte sie eine Zusicherung, die es dort nicht gibt.
const helpers = await import('../server/routes/budget/helpers.js');
const MONTH = helpers.todayLocalDateKey().slice(0, 7);
const PAST_MONTH = '2026-01';
// Die Logik-Tests rechnen bewusst ueber den ganzen Haushalt - ausdruecklich,
// denn ohne Kontext wirft computePlanProgress (fail-closed, #659).
const HOUSEHOLD = { householdWide: true };

database.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('owner', 'Owner', 'x', 'admin')").run();

// Zwei Ausgabenkategorien aus den Default-Seeds ziehen.
const expenseCats = database.prepare("SELECT key FROM budget_categories WHERE type = 'expense' ORDER BY sort_order LIMIT 2").all();
assert.ok(expenseCats.length >= 2, 'zwei Ausgabenkategorien erwartet');
const [catA, catB] = expenseCats.map((c) => c.key);

function seedEntries() {
  database.prepare('DELETE FROM budget_entries').run();
  database.prepare('DELETE FROM budget_plans').run();
  const ins = database.prepare("INSERT INTO budget_entries (title, amount, category, date, created_by) VALUES (?, ?, ?, ?, 1)");
  ins.run('Gehalt', 3000, catA, `${MONTH}-01`);        // Einnahme
  ins.run('Ausgabe A1', -120, catA, `${MONTH}-05`);
  ins.run('Ausgabe A2', -80,  catA, `${MONTH}-15`);    // catA Ausgaben gesamt 200
  ins.run('Ausgabe B',  -450, catB, `${MONTH}-10`);    // catB Ausgaben gesamt 450
  ins.run('Alt', -999, catB, '2026-06-10');            // anderer Monat → ignoriert
}

// At their real prefix with the central error handler (#2810): validateRequest()
// finds its operation by the mount and answers through next(err).
const server = (await createBudgetApp({
  mount: ['budget'],
  auth: (req, _res, next) => { req.authUserId = 1; req.authRole = 'admin'; next(); },
})).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}/api/v1/budget`;

try {
  // ---- computePlanProgress: reine Logik -------------------------------------
  await test('computePlanProgress: ohne Betrachter-Kontext wirft sie statt alles zu zaehlen', () => {
    // Ein stiller Default auf den ganzen Haushalt oeffnete das Leck aus #659
    // fuer jeden kuenftigen Aufrufer, der die Argumente vergisst - gruen.
    const { budgetFilter, budgetCategoryExpr } = helpers;
    const req = { query: {}, authUserId: 1, session: { userId: 1 } };
    for (const [label, ctx] of [
      ['ohne Kontext', undefined],
      ['leeres Objekt', {}],
      ['nur Filter', { filter: budgetFilter(req, 'budget_entries') }],
      ['nur Kategorie-Ausdruck', { categoryExpr: budgetCategoryExpr(req, 'budget_entries') }],
      ['householdWide nicht true', { householdWide: 1 }],
      ['householdWide plus Filter', { householdWide: true, filter: budgetFilter(req, 'budget_entries') }],
    ]) {
      assert.throws(() => computePlanProgress(database, MONTH, ctx), TypeError, `${label}: muss werfen`);
    }
    assert.ok(computePlanProgress(database, MONTH, {
      filter: budgetFilter(req, 'budget_entries'),
      categoryExpr: budgetCategoryExpr(req, 'budget_entries'),
    }), 'mit Betrachter-Kontext rechnet sie');
    assert.ok(computePlanProgress(database, MONTH, HOUSEHOLD), 'ausdruecklich haushaltsweit ebenso');
  });

  await test('computePlanProgress: leer → keine Pläne, kein Sparziel', () => {
    seedEntries();
    const r = computePlanProgress(database, MONTH, HOUSEHOLD);
    assert.deepEqual(r.plans, []);
    assert.equal(r.savings, null);
    assert.equal(r.totalPlanned, 0);
  });

  await test('computePlanProgress: Kategorie unter/über Budget', () => {
    seedEntries();
    database.prepare('INSERT INTO budget_plans (category, amount) VALUES (?, ?)').run(catA, 300); // Ist 200 < 300
    database.prepare('INSERT INTO budget_plans (category, amount) VALUES (?, ?)').run(catB, 400); // Ist 450 > 400
    const r = computePlanProgress(database, MONTH, HOUSEHOLD);
    const byCat = Object.fromEntries(r.plans.map((p) => [p.category, p]));
    assert.equal(byCat[catA].planned, 300);
    assert.equal(byCat[catA].actual, 200);
    assert.equal(byCat[catA].remaining, 100);
    assert.equal(byCat[catA].over, false);
    assert.equal(byCat[catB].actual, 450);
    assert.equal(byCat[catB].remaining, -50);
    assert.equal(byCat[catB].over, true);
    assert.equal(r.totalPlanned, 700);
    assert.equal(r.totalActual, 650);
    // Sortierung: höchste Auslastung (catB 1.125) zuerst.
    assert.equal(r.plans[0].category, catB);
  });

  await test('computePlanProgress: Sparziel vs. Netto-Saldo', () => {
    seedEntries(); // income 3000, expenses 650 → balance 2350
    database.prepare('INSERT INTO budget_plans (category, amount) VALUES (?, ?)').run(BUDGET_SAVINGS_KEY, 2000);
    const r = computePlanProgress(database, MONTH, HOUSEHOLD);
    assert.ok(r.savings);
    assert.equal(r.savings.planned, 2000);
    assert.equal(r.savings.actual, 2350);
    assert.equal(r.savings.met, true);
    assert.equal(r.plans.length, 0, 'Sentinel taucht nicht als Kategorie-Plan auf');
  });

  await test('computePlanProgress: Sparziel nicht erreicht', () => {
    seedEntries();
    database.prepare('INSERT INTO budget_plans (category, amount) VALUES (?, ?)').run(BUDGET_SAVINGS_KEY, 3000);
    const r = computePlanProgress(database, MONTH, HOUSEHOLD);
    assert.equal(r.savings.met, false);
    assert.equal(r.savings.remaining, 650); // 3000 - 2350
  });

  // ---- Kein Urteil ueber die Vergangenheit (#1005) ---------------------------
  await test('vergangener Monat: geplant/ist bleiben, over faellt weg', () => {
    seedEntries();
    database.prepare('INSERT INTO budget_plans (category, amount) VALUES (?, ?)').run(catB, 400);
    const now  = computePlanProgress(database, MONTH, HOUSEHOLD);
    const past = computePlanProgress(database, PAST_MONTH, HOUSEHOLD);
    assert.equal(now.isCurrentMonth, true);
    assert.equal(past.isCurrentMonth, false);
    assert.equal(now.plans[0].over, true, 'laufender Monat behaelt sein Urteil');
    const pastRow = past.plans.find((p) => p.category === catB);
    assert.ok(pastRow, 'der Plan wird weiter ausgewiesen');
    assert.equal(pastRow.planned, 400, 'geplant ist eine Tatsache und bleibt');
    assert.equal(pastRow.over, null, 'ueber das Damals urteilt Yuvomi nicht');
  });

  await test('vergangener Monat: Planaenderung dreht kein altes Urteil mehr um', () => {
    // Der Kern von #1005: budget_plans hat keine Zeitachse, ein spaeter gesetzter
    // Betrag kippte vorher das "ueber Budget" eines abgeschlossenen Monats.
    seedEntries();
    database.prepare('INSERT INTO budget_plans (category, amount) VALUES (?, ?)').run(catB, 500);
    const before = computePlanProgress(database, PAST_MONTH, HOUSEHOLD).plans.find((p) => p.category === catB);
    database.prepare('UPDATE budget_plans SET amount = ? WHERE category = ?').run(400, catB);
    const after = computePlanProgress(database, PAST_MONTH, HOUSEHOLD).plans.find((p) => p.category === catB);
    assert.equal(before.over, null);
    assert.equal(after.over, null, 'kein Urteil, also auch kein rueckwirkend gedrehtes');
  });

  await test('vergangener Monat: auch das Sparziel urteilt nicht', () => {
    seedEntries();
    database.prepare('INSERT INTO budget_plans (category, amount) VALUES (?, ?)').run(BUDGET_SAVINGS_KEY, 2000);
    assert.equal(computePlanProgress(database, MONTH, HOUSEHOLD).savings.met, true);
    assert.equal(computePlanProgress(database, PAST_MONTH, HOUSEHOLD).savings.met, null);
  });

  // ---- Routen ---------------------------------------------------------------
  await test('PUT legt Plan an, GET liefert Fortschritt', async () => {
    seedEntries();
    const put = await fetch(`${base}/plans/${catA}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: 250 }),
    });
    assert.equal(put.status, 200);
    const get = await fetch(`${base}/plans?month=${MONTH}`);
    const body = (await get.json()).data;
    assert.equal(body.month, MONTH);
    assert.equal(body.plans[0].category, catA);
    assert.equal(body.plans[0].planned, 250);
    assert.equal(body.plans[0].actual, 200);
  });

  await test('PUT /plans/:category kollidiert nicht mit /:id (kein Entry-Update)', async () => {
    seedEntries();
    const before = database.prepare('SELECT COUNT(*) AS n FROM budget_entries').get().n;
    await fetch(`${base}/plans/${catA}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: 100 }),
    });
    const after = database.prepare('SELECT COUNT(*) AS n FROM budget_entries').get().n;
    assert.equal(before, after, 'Einträge unverändert');
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM budget_plans WHERE category = ?').get(catA).n, 1);
  });

  await test('PUT ist idempotent (Upsert)', async () => {
    seedEntries();
    for (const a of [100, 175]) {
      await fetch(`${base}/plans/${catA}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: a }),
      });
    }
    assert.equal(database.prepare('SELECT amount FROM budget_plans WHERE category = ?').get(catA).amount, 175);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM budget_plans').get().n, 1);
  });

  await test('PUT Sparziel via Sentinel', async () => {
    seedEntries();
    const res = await fetch(`${base}/plans/${encodeURIComponent(BUDGET_SAVINGS_KEY)}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: 1500 }),
    });
    assert.equal(res.status, 200);
    const body = (await (await fetch(`${base}/plans?month=${MONTH}`)).json()).data;
    assert.ok(body.savings);
    assert.equal(body.savings.planned, 1500);
  });

  await test('PUT lehnt ungültige Kategorie ab (400)', async () => {
    const res = await fetch(`${base}/plans/__not_a_category__`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount: 100 }),
    });
    assert.equal(res.status, 400);
  });

  await test('PUT lehnt nicht-positiven Betrag ab (400)', async () => {
    for (const amount of [0, -5]) {
      const res = await fetch(`${base}/plans/${catA}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount }),
      });
      assert.equal(res.status, 400, `amount=${amount}`);
    }
  });

  await test('DELETE entfernt Plan', async () => {
    seedEntries();
    database.prepare('INSERT INTO budget_plans (category, amount) VALUES (?, ?)').run(catA, 250);
    const res = await fetch(`${base}/plans/${catA}`, { method: 'DELETE' });
    assert.equal(res.status, 200);
    assert.equal(database.prepare('SELECT COUNT(*) AS n FROM budget_plans WHERE category = ?').get(catA).n, 0);
  });

  await test('computeStats liefert plans-Map für Ziel-Marker', () => {
    seedEntries();
    database.prepare('INSERT INTO budget_plans (category, amount) VALUES (?, ?)').run(catA, 250);
    database.prepare('INSERT INTO budget_plans (category, amount) VALUES (?, ?)').run(BUDGET_SAVINGS_KEY, 900);
    const stats = budget.computeStats(database, { range: 'month', anchor: `${MONTH}-15` });
    assert.equal(stats.plans[catA], 250);
    assert.ok(!(BUDGET_SAVINGS_KEY in stats.plans), 'Sparziel nicht in Kategorie-Plänen');
  });

  // ---- One month's own amount, and a history that stays (#1001) -------------
  const send = async (/** @type {any} */ method, /** @type {any} */ url, /** @type {any} */ body = undefined) => {
    const res = await fetch(`${base}${url}`, {
      method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: await res.json() };
  };
  const onDay = async (/** @type {any} */ day, /** @type {any} */ fn) => {
    mock.timers.enable({ apis: ['Date'], now: Date.parse(`${day}T12:00:00Z`) });
    try { return await fn(); } finally { mock.timers.reset(); }
  };
  const fresh = (startDay = 1) => {
    seedEntries();
    database.prepare('DELETE FROM budget_plan_history').run();
    database.prepare('DELETE FROM budget_plan_months').run();
    database.prepare("UPDATE sync_config SET value = '2026-01-10' WHERE key = 'budget_plan_history_since'").run();
    database.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('budget_month_start', ?)").run(String(startDay));
  };
  const month = async (/** @type {any} */ m) => (await send('GET', `/plans?month=${m}`)).body.data;
  const row = async (/** @type {any} */ m, /** @type {any} */ cat) => (await month(m)).plans.find((/** @type {any} */ p) => p.category === cat);
  const pick = (/** @type {any} */ p) => p && { planned: p.planned, over: p.over };

  await test('the migration records since when the history is known', () => {
    const since = database.prepare("SELECT value FROM sync_config WHERE key = 'budget_plan_history_since'").get();
    assert.match(since?.value ?? '', /^\d{4}-\d{2}-\d{2}$/);
  });

  await test('a new steady amount holds from this month on, earlier months keep theirs and are judged', async () => {
    fresh();
    await onDay('2026-03-15', () => send('PUT', `/plans/${catB}`, { amount: 500 }));
    await onDay('2026-07-15', () => send('PUT', `/plans/${catB}`, { amount: 400 }));
    await onDay('2026-07-20', async () => {
      // June has 999 spent on catB.
      assert.deepEqual(pick(await row('2026-06', catB)), { planned: 500, over: true });
      assert.equal((await row('2026-06', catB)).steady, 400);
      assert.equal((await row('2026-07', catB)).planned, 400);
      assert.equal((await row('2026-09', catB)).planned, 400);
      assert.equal((await row('2026-09', catB)).over, null);
    });
  });

  await test('months before the history began are measured against the steady amount, without a verdict', async () => {
    fresh();
    await onDay('2026-03-15', () => send('PUT', `/plans/${catB}`, { amount: 500 }));
    await onDay('2026-07-15', async () => {
      assert.deepEqual(pick(await row('2025-12', catB)), { planned: 500, over: null });
      assert.equal((await month('2025-12')).recorded, undefined);
      assert.equal((await month('2026-06')).recorded, true);
    });
  });

  await test('a budget set later does not appear in months that had none, a removed one stays in them', async () => {
    fresh();
    await onDay('2026-05-15', () => send('PUT', `/plans/${catB}`, { amount: 500 }));
    await onDay('2026-07-15', async () => {
      assert.equal(await row('2026-04', catB), undefined);
      await send('DELETE', `/plans/${catB}`);
      assert.equal(await row('2026-07', catB), undefined);
      assert.equal((await row('2026-06', catB)).planned, 500);
      assert.equal((await row('2026-06', catB)).steady, null);
    });
  });

  await test('one month gets its own amount and can be set back', async () => {
    fresh();
    await onDay('2026-07-15', async () => {
      await send('PUT', `/plans/${catB}`, { amount: 400 });
      const put = await send('PUT', `/plans/${catB}/months/2026-12`, { amount: 700 });
      assert.equal(put.status, 200);
      const dec = await row('2026-12', catB);
      assert.deepEqual([dec.planned, dec.steady, dec.own, dec.over], [700, 400, true, null]);
      assert.equal((await row('2026-11', catB)).planned, 400);
      assert.equal((await send('DELETE', `/plans/${catB}/months/2026-12`)).status, 200);
      assert.equal((await row('2026-12', catB)).planned, 400);
      assert.equal((await row('2026-12', catB)).own, undefined);
    });
  });

  await test('a month amount of its own is judged in a closed month, also before the history began', async () => {
    fresh();
    await onDay('2026-07-15', async () => {
      await send('PUT', `/plans/${catB}/months/2026-06`, { amount: 1000 });
      assert.deepEqual(pick(await row('2026-06', catB)), { planned: 1000, over: false });
      await send('PUT', `/plans/${catB}/months/2025-12`, { amount: 10 });
      assert.deepEqual(pick(await row('2025-12', catB)), { planned: 10, over: false });
    });
  });

  await test('0 for a month is a plan, no plan is no row; the steady amount still refuses 0', async () => {
    fresh();
    await onDay('2026-06-15', async () => {
      assert.equal((await send('PUT', `/plans/${catB}`, { amount: 0 })).status, 400);
      assert.equal(await row('2026-06', catB), undefined);
      assert.equal((await send('PUT', `/plans/${catB}/months/2026-06`, { amount: 0 })).status, 200);
      const june = await row('2026-06', catB);
      assert.deepEqual([june.planned, june.steady, june.over, june.ratio], [0, null, true, 1]);
    });
  });

  await test('removing the steady amount leaves a month that has its own', async () => {
    fresh();
    await onDay('2026-07-15', async () => {
      await send('PUT', `/plans/${catB}`, { amount: 400 });
      await send('PUT', `/plans/${catB}/months/2026-08`, { amount: 700 });
      await send('DELETE', `/plans/${catB}`);
      assert.equal((await row('2026-08', catB)).planned, 700);
      assert.equal(await row('2026-09', catB), undefined);
    });
  });

  await test('a client that knows only the steady amount does not wipe a month amount', async () => {
    fresh();
    await onDay('2026-07-15', async () => {
      await send('PUT', `/plans/${catB}/months/2026-07`, { amount: 700 });
      await send('PUT', `/plans/${catB}`, { amount: 300 });
      assert.equal((await row('2026-07', catB)).planned, 700);
      assert.equal((await row('2026-08', catB)).planned, 300);
    });
  });

  await test('two writes in one month: the last one holds, earlier months keep the original', async () => {
    fresh();
    await onDay('2026-03-15', () => send('PUT', `/plans/${catB}`, { amount: 500 }));
    await onDay('2026-07-15', async () => {
      await send('PUT', `/plans/${catB}`, { amount: 400 });
      await send('PUT', `/plans/${catB}`, { amount: 450 });
      assert.equal((await row('2026-07', catB)).planned, 450);
      assert.equal((await row('2026-06', catB)).planned, 500);
    });
  });

  await test('with a month starting on the 25th, the change belongs to the running household month', async () => {
    fresh(25);
    await onDay('2026-03-15', () => send('PUT', `/plans/${catB}`, { amount: 500 }));
    // 26 July is already the household month August.
    await onDay('2026-07-26', async () => {
      await send('PUT', `/plans/${catB}`, { amount: 400 });
      assert.equal((await row('2026-07', catB)).planned, 500);
      assert.equal((await row('2026-08', catB)).planned, 400);
    });
  });

  await test('the savings goal keeps its history and takes a month amount', async () => {
    fresh();
    await onDay('2026-03-15', () => send('PUT', `/plans/${BUDGET_SAVINGS_KEY}`, { amount: 100 }));
    await onDay('2026-07-15', async () => {
      await send('PUT', `/plans/${BUDGET_SAVINGS_KEY}`, { amount: 200 });
      await send('PUT', `/plans/${BUDGET_SAVINGS_KEY}/months/2026-07`, { amount: 0 });
      assert.equal((await month('2026-06')).savings.planned, 100);
      assert.equal((await month('2026-06')).savings.met, false);
      const july = (await month('2026-07')).savings;
      assert.deepEqual([july.planned, july.steady, july.own, july.met], [0, 200, true, true]);
    });
  });

  await test('the reports markers and the overview tile read the amount of their month', async () => {
    fresh();
    await onDay('2026-07-15', async () => {
      await send('PUT', `/plans/${catB}`, { amount: 400 });
      await send('PUT', `/plans/${catB}/months/2026-07`, { amount: 700 });
      await send('PUT', `/plans/${BUDGET_SAVINGS_KEY}/months/2026-07`, { amount: 250 });
      assert.equal((/** @type {any} */ (budget.computeStats(database, { range: 'month', anchor: '2026-07-15' }).plans))[catB], 700);
      assert.equal((/** @type {any} */ (budget.computeStats(database, { range: 'month', anchor: '2026-08-15' }).plans))[catB], 400);
      const { budgetOverviewSlice } = await import('../server/services/budget-slices.ts');
      assert.equal(budgetOverviewSlice(database, { userId: 1, wall: false }, /** @type {any} */ ({}), { month: '2026-07' }).budget.savingsGoal, 250);
    });
  });

  await test('a household without month amounts gets the answer it got before', async () => {
    fresh();
    await send('PUT', `/plans/${catA}`, { amount: 300 });
    await send('PUT', `/plans/${BUDGET_SAVINGS_KEY}`, { amount: 100 });
    const data = await month(MONTH);
    assert.deepEqual(Object.keys(data.plans[0]), ['category', 'planned', 'actual', 'remaining', 'ratio', 'over']);
    assert.deepEqual(Object.keys(data.savings), ['planned', 'actual', 'remaining', 'ratio', 'met', 'income']);
  });

  await test('a renamed category keeps its month amounts', async () => {
    fresh();
    await send('PUT', `/plans/${catB}/months/2026-12`, { amount: 700 });
    database.prepare('UPDATE budget_categories SET name = ? WHERE key = ?').run('Renamed', catB);
    assert.equal((await row('2026-12', catB)).planned, 700);
  });

  await test('the month route refuses a bad month, an unknown category and a negative amount', async () => {
    fresh();
    assert.equal((await send('PUT', `/plans/${catB}/months/2026-13`, { amount: 5 })).status, 400);
    assert.equal((await send('PUT', '/plans/nope/months/2026-12', { amount: 5 })).status, 400);
    assert.equal((await send('PUT', `/plans/${catB}/months/2026-12`, { amount: -1 })).status, 400);
    assert.equal((await send('PUT', `/plans/${catB}/months/2026-12`, {})).status, 400);
  });

  await test('a deleted category takes its plan with it', async () => {
    fresh();
    const made = await send('POST', '/categories', { name: 'Holiday', type: 'expense' });
    const key = made.body.data.key;
    await send('PUT', `/plans/${key}`, { amount: 100 });
    await send('PUT', `/plans/${key}/months/2026-12`, { amount: 900 });
    assert.equal((await fetch(`${base}/categories/${key}`, { method: 'DELETE' })).status, 204);
    for (const table of ['budget_plans', 'budget_plan_months', 'budget_plan_history']) {
      assert.equal(database.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE category = ?`).get(key).n, 0, table);
    }
  });

  await test('an edit outranks a history row dated a day ahead of the household', async () => {
    fresh();
    const { monthPlan, setSteadyAmount } = await import('../server/services/budget-plan-amounts.ts');
    const planned = () => monthPlan(database, '2026-03', { startDay: 1, currentMonth: '2026-04' }).amounts.get(catA)?.planned;
    // Upgraded in the evening west of the server: the server's date is already tomorrow.
    database.prepare('INSERT INTO budget_plans (category, amount) VALUES (?, 300)').run(catA);
    database.prepare("INSERT INTO budget_plan_history (category, changed_on, amount) VALUES (?, '2026-03-11', 300)").run(catA);
    setSteadyAmount(database, catA, 500, { today: '2026-03-10' });
    assert.equal(planned(), 500, 'changed the same evening');
    setSteadyAmount(database, catA, null, { today: '2026-03-10' });
    assert.equal(planned(), undefined, 'and removed');
  });

  await test('the upgrade keeps every number of the current month and starts the history with today', async () => {
    // @ts-expect-error the driver ships no type declarations (TS7016)
    const { default: Database } = await import('better-sqlite3-multiple-ciphers');
    const added = /** @type {any} */ (db.MIGRATIONS.find((m) => m.description.startsWith('Budget plans: an amount for one month')));
    const old = new Database(':memory:');
    db.migrate(old, db.MIGRATIONS.filter((m) => m.version < added.version));
    old.prepare("INSERT INTO users (username, display_name, password_hash, role) VALUES ('o', 'O', 'x', 'admin')").run();
    old.prepare("INSERT INTO budget_plans (category, amount) VALUES (?, 300), ('__savings__', 100)").run(catA);
    old.prepare("INSERT INTO budget_entries (title, amount, category, date, created_by) VALUES ('A', -120, ?, ?, 1)").run(catA, `${MONTH}-05`);
    db.migrate(old, [added]);
    const now = /** @type {any} */ (computePlanProgress(old, MONTH, /** @type {any} */ (HOUSEHOLD)));
    assert.deepEqual(now.plans, [{ category: catA, planned: 300, actual: 120, remaining: 180, ratio: 0.4, over: false }]);
    assert.deepEqual(now.savings, { planned: 100, actual: -120, remaining: 220, ratio: -1.2, met: false, income: 0 });
    assert.equal(old.prepare('SELECT COUNT(*) AS n FROM budget_plan_history').get().n, 2);
    // The upgrade month is recorded, the one before it is not.
    assert.equal((/** @type {any} */ (computePlanProgress(old, '2026-01', /** @type {any} */ (HOUSEHOLD)))).recorded, undefined);
    old.close();
  });

  console.log(`\n${passed} passed`);
} finally {
  server.close();
}
