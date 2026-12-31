/**
 * Test: Meals-Routen (Härtung, Coverage-Track)
 * Zweck: End-to-End über den echten Meals-Router - härtet die bislang nur via
 *        DB-Logik simulierte Route-Schicht ab (test-meals.js baut die Handler
 *        nach, ruft sie aber nicht auf). Fokus: Validierung (400), Nicht-
 *        gefunden (404), Zustandsübergänge der Wiederholungs-Serien
 *        (Template/Exceptions/Instanzen), Zutaten-CRUD und die Transfer-Semantik
 *        „Zutaten → Einkaufsliste" (nur offene übertragen, Idempotenz, Wochen-Scope).
 *        Meals sind haushaltsweit (kein owner/visibility), daher kein Auth-Gate-Teil.
 * Ausführen: node --test test/test-meals-routes.js
 */

process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';
process.env.DB_PATH = ':memory:';

import test from 'node:test';
import assert from 'node:assert/strict';
import { createContactsMealsApp } from './contacts-meals-app.js';

const dbmod = await import('../server/db.js');
// Der Einkaufs-Router hängt mit drin, weil die Rücknahme eines Transfers über
// ihn läuft (POST /shopping/items/undo-transfer). Beim Mahlzeit-Pfad gehört das
// `on_shopping_list`-Flag zum Übertrag und muss mit zurück - das ist ohne beide
// Router nicht prüfbar.
const { default: shoppingRouter } = await import('../server/routes/shopping/index.ts');
const { addDays, mealWeekday } = await import('../server/services/meal-recurrence.js');
const db = dbmod.get();

const U = db.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('u','U','x','member')`).run().lastInsertRowid;
const LIST = db.prepare(`INSERT INTO shopping_lists (name, created_by) VALUES ('REWE', ?)`).run(U).lastInsertRowid;
const RECIPE = db.prepare(`INSERT INTO recipes (title, created_by) VALUES ('Suppe', ?)`).run(U).lastInsertRowid;

let actor = { id: U, role: 'member' };
// Am echten Praefix samt Fehlerhandler (#2810): validateRequest() findet die
// Operation ueber `req.baseUrl`. Die Pfade der Faelle bleiben relativ zum
// Essensplan, `call()` setzt das Praefix davor.
const app = await createContactsMealsApp({
  mount: ['meals'],
  auth: (req, _res, next) => {
    req.authUserId = actor.id;
    req.authRole = actor.role;
    req.session = { userId: actor.id, role: actor.role };
    next();
  },
  after: [['/api/v1/shopping', shoppingRouter]],
});
const server = app.listen(0, '127.0.0.1');
const baseUrl = await new Promise((r) => server.on('listening', () => r(`http://127.0.0.1:${server.address().port}`)));

async function call(method, path, body) {
  const prefix = path.startsWith('/shopping') ? '/api/v1' : '/api/v1/meals';
  const res = await fetch(`${baseUrl}${prefix}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 204/leer */ }
  return { status: res.status, body: json };
}

async function createMeal(fields) {
  return call('POST', '/', { date: '2026-06-15', meal_type: 'lunch', title: 'Pasta', ...fields });
}

// --------------------------------------------------------------------------
// GET /suggestions
// --------------------------------------------------------------------------
test('GET /suggestions: leere Query liefert leere Liste', async () => {
  const r = await call('GET', '/suggestions');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.data, []);
});

test('GET /suggestions: Präfix-Treffer liefert distinct Titel + Typ', async () => {
  await createMeal({ date: '2026-01-05', title: 'Lasagne' });
  await createMeal({ date: '2026-01-06', title: 'Lasagne' }); // Duplikat → DISTINCT
  const r = await call('GET', '/suggestions?q=Las');
  assert.equal(r.status, 200);
  assert.equal(r.body.data.length, 1);
  assert.equal(r.body.data[0].title, 'Lasagne');
  assert.equal(r.body.data[0].meal_type, 'lunch');
});

// --------------------------------------------------------------------------
// POST / (anlegen) - Validierung
// --------------------------------------------------------------------------
test('POST /: fehlender meal_type → 400', async () => {
  const r = await call('POST', '/', { date: '2026-06-15', title: 'X' });
  assert.equal(r.status, 400);
  // Seit #2810 das Schema vor der Route (vorher der deutsche Satz der Route).
  assert.equal(r.body.reason, 'validation');
  assert.ok(r.body.fields.some((/** @type {any} */ f) => f.path === 'body/meal_type' && f.rule === 'required'), JSON.stringify(r.body));
});

test('POST /: ungültiger meal_type → 400', async () => {
  const r = await createMeal({ meal_type: 'brunch' });
  assert.equal(r.status, 400);
});

test('POST /: ungültiges Datum → 400', async () => {
  const r = await createMeal({ date: '15.06.2026' });
  assert.equal(r.status, 400);
});

test('POST /: unbekannte recipe_id → 400', async () => {
  const r = await createMeal({ recipe_id: 99999 });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'Recipe not found.');
  assert.equal(r.body.reason, 'meals_selected_recipe_not_found');
});

test('POST /: Erfolg persistiert Mahlzeit + Zutaten, created_by gesetzt', async () => {
  const r = await createMeal({
    title: 'Curry',
    notes: 'scharf',
    ingredients: [{ name: 'Reis', quantity: '200g' }, { name: '' }], // leere gefiltert
  });
  assert.equal(r.status, 201);
  const meal = r.body.data;
  assert.equal(meal.title, 'Curry');
  assert.equal(meal.created_by, U);
  assert.equal(meal.ingredients.length, 1);
  assert.equal(meal.ingredients[0].name, 'Reis');
  const row = db.prepare('SELECT created_by FROM meals WHERE id = ?').get(meal.id);
  assert.equal(row.created_by, U);
});

// Synthetisches Zukunftsdatum: die Materialisierung greift nur für Vorlagen mit
// start_date <= Wochenende. Ein Datum weit in der Zukunft entkoppelt diesen Test
// von der Systemuhr - der spätere „GET / ohne Woche"-Aufruf (aktuelle Woche) kann
// diese Vorlage nie versehentlich vor-materialisieren.
const RECUR_BASE = '2040-06-04';

test('POST / mit repeat_weekly: Template + Sofort-Instanz mit recurrence_template_id', async () => {
  const r = await createMeal({ date: RECUR_BASE, title: 'Wochen-Pasta', repeat_weekly: true });
  assert.equal(r.status, 201);
  const meal = r.body.data;
  assert.ok(meal.recurrence_template_id, 'Instanz trägt Template-Bezug');
  const tpl = db.prepare('SELECT * FROM meal_recurrence_templates WHERE id = ?').get(meal.recurrence_template_id);
  assert.equal(tpl.title, 'Wochen-Pasta');
  assert.equal(tpl.weekday, mealWeekday(RECUR_BASE));
});

// --------------------------------------------------------------------------
// GET / (Wochenübersicht)
// --------------------------------------------------------------------------
test('GET / ohne Woche liefert Struktur mit weekStart/weekEnd', async () => {
  const r = await call('GET', '/');
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.data));
  assert.match(r.body.weekStart, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(r.body.weekEnd, /^\d{4}-\d{2}-\d{2}$/);
});

test('GET /?week: weekStart/weekEnd folgen dem Haushaltswochenstartag (#2075)', async () => {
  // 2026-03-26 ist ein Donnerstag.
  // Montag-Start (Standard): 2026-03-23 … 2026-03-29
  const rMo = await call('GET', '/?week=2026-03-26');
  assert.equal(rMo.body.weekStart, '2026-03-23', 'Montag-Start: Wochenbeginn Montag');
  assert.equal(rMo.body.weekEnd,   '2026-03-29', 'Montag-Start: Wochenende Sonntag');

  // Sonntag-Start: 2026-03-22 … 2026-03-28
  db.prepare("INSERT INTO sync_config (key, value) VALUES ('week_start', 'sunday') ON CONFLICT(key) DO UPDATE SET value = 'sunday'").run();
  const rSo = await call('GET', '/?week=2026-03-26');
  assert.equal(rSo.body.weekStart, '2026-03-22', 'Sonntag-Start: Wochenbeginn Sonntag');
  assert.equal(rSo.body.weekEnd,   '2026-03-28', 'Sonntag-Start: Wochenende Samstag');

  // Samstag-Start: 2026-03-21 … 2026-03-27
  db.prepare("UPDATE sync_config SET value = 'saturday' WHERE key = 'week_start'").run();
  const rSa = await call('GET', '/?week=2026-03-26');
  assert.equal(rSa.body.weekStart, '2026-03-21', 'Samstag-Start: Wochenbeginn Samstag');
  assert.equal(rSa.body.weekEnd,   '2026-03-27', 'Samstag-Start: Wochenende Freitag');

  // Zurücksetzen
  db.prepare("DELETE FROM sync_config WHERE key = 'week_start'").run();
});

test('GET /?week: nur Meals der Woche, sortiert nach meal_type (breakfast<lunch<dinner<snack)', async () => {
  // isolierte Woche im März 2026
  await createMeal({ date: '2026-03-10', meal_type: 'dinner', title: 'D' });
  await createMeal({ date: '2026-03-10', meal_type: 'breakfast', title: 'B' });
  await createMeal({ date: '2026-03-10', meal_type: 'snack', title: 'S' });
  await createMeal({ date: '2026-03-10', meal_type: 'lunch', title: 'L' });
  const r = await call('GET', '/?week=2026-03-10');
  assert.equal(r.status, 200);
  const sameDay = r.body.data.filter((m) => m.date === '2026-03-10');
  assert.deepEqual(sameDay.map((m) => m.meal_type), ['breakfast', 'lunch', 'dinner', 'snack']);
  assert.ok('ingredients' in sameDay[0]);
});

test('GET /?week: materialisiert wiederkehrende Meals in Folgewoche', async () => {
  // Template aus RECUR_BASE (siehe repeat_weekly-Test) → Instanz eine Woche später
  const next = addDays(RECUR_BASE, 7);
  const before = db.prepare('SELECT COUNT(*) c FROM meals WHERE date = ?').get(next).c;
  assert.equal(before, 0, 'noch keine Instanz vor GET');
  const r = await call('GET', `/?week=${next}`);
  assert.equal(r.status, 200);
  const inst = db.prepare('SELECT * FROM meals WHERE date = ? AND recurrence_template_id IS NOT NULL').get(next);
  assert.ok(inst, 'Instanz materialisiert');
  assert.equal(inst.title, 'Wochen-Pasta');
});

// --------------------------------------------------------------------------
// POST /apply-plan
// --------------------------------------------------------------------------
test('POST /apply-plan: leere Zuweisungen → 400', async () => {
  const r = await call('POST', '/apply-plan', { assignments: [] });
  assert.equal(r.status, 400);
});

test('POST /apply-plan: ungültige Zuweisung → 400 (nichts angelegt)', async () => {
  const before = db.prepare('SELECT COUNT(*) c FROM meals').get().c;
  const r = await call('POST', '/apply-plan', {
    assignments: [
      { date: '2026-04-01', meal_type: 'lunch', title: 'ok' },
      { date: '2026-04-01', meal_type: 'brunch', title: 'bad' },
    ],
  });
  assert.equal(r.status, 400);
  const after = db.prepare('SELECT COUNT(*) c FROM meals').get().c;
  assert.equal(after, before, 'kein Teil-Insert bei Validierungsfehler');
});

test('POST /apply-plan: unbekannte recipe_id → 400', async () => {
  const r = await call('POST', '/apply-plan', {
    assignments: [{ date: '2026-04-01', meal_type: 'lunch', title: 'x', recipe_id: 99999 }],
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'Recipe not found.');
  assert.equal(r.body.reason, 'meals_selected_recipe_not_found');
});

test('POST /apply-plan: legt mehrere Mahlzeiten an', async () => {
  const r = await call('POST', '/apply-plan', {
    assignments: [
      { date: '2026-04-06', meal_type: 'breakfast', title: 'Müsli' },
      { date: '2026-04-06', meal_type: 'lunch', title: 'Salat' },
    ],
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.length, 2);
});

test('POST /apply-plan mit replace_existing: ersetzt Meals im selben Slot', async () => {
  await createMeal({ date: '2026-04-13', meal_type: 'dinner', title: 'Alt' });
  const r = await call('POST', '/apply-plan', {
    replace_existing: true,
    assignments: [{ date: '2026-04-13', meal_type: 'dinner', title: 'Neu' }],
  });
  assert.equal(r.status, 201);
  const rows = db.prepare(`SELECT title FROM meals WHERE date = '2026-04-13' AND meal_type = 'dinner'`).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, 'Neu');
});

test('POST /apply-plan mit replace_existing ist atomar: scheitert eine Zuweisung, steht der alte Plan unveraendert', async () => {
  await createMeal({ date: '2026-04-14', meal_type: 'dinner', title: 'Alt 1' });
  await createMeal({ date: '2026-04-15', meal_type: 'dinner', title: 'Alt 2' });
  const plan = () => db.prepare(`SELECT id, title FROM meals WHERE date IN ('2026-04-14', '2026-04-15') ORDER BY id`).all();
  const before = plan();
  assert.equal(before.length, 2);
  // Die zweite Zuweisung scheitert erst beim Schreiben, nach dem Leeren der Slots und nach der ersten.
  db.exec(`CREATE TEMP TRIGGER plan_breaks BEFORE INSERT ON meals WHEN NEW.title = 'Kaputt' BEGIN SELECT RAISE(ABORT, 'kaputt'); END`);
  try {
    const r = await call('POST', '/apply-plan', {
      replace_existing: true,
      assignments: [{ date: '2026-04-14', meal_type: 'dinner', title: 'Neu' }, { date: '2026-04-15', meal_type: 'dinner', title: 'Kaputt' }],
    });
    assert.equal(r.status, 500);
  } finally {
    db.exec('DROP TRIGGER plan_breaks');
  }
  assert.deepEqual(plan(), before);
});

// Die OpenAPI-Beschreibung versprach seit v2.52.0 ein Überspringen belegter
// Slots ohne replace_existing. Die Route hat nie übersprungen, sie legt
// dazu; die Beschreibung folgt jetzt dem Code, und diese Tests halten den
// Vertrag fest (Überspringen macht das Frontend selbst, meals.js
// buildRandomMealAssignments).
test('POST /apply-plan ohne replace_existing: legt neben belegten Slot dazu, überspringt nicht', async () => {
  await createMeal({ date: '2026-04-20', meal_type: 'dinner', title: 'Bestand' });
  const r = await call('POST', '/apply-plan', {
    assignments: [{ date: '2026-04-20', meal_type: 'dinner', title: 'Neu' }],
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.length, 1);
  const titles = db.prepare(`SELECT title FROM meals WHERE date = '2026-04-20' AND meal_type = 'dinner' ORDER BY id`).all().map((m) => m.title);
  assert.deepEqual(titles, ['Bestand', 'Neu']);
});

test('POST /apply-plan mit replace_existing: leert nur die genannten Datum/Typ-Paare', async () => {
  await createMeal({ date: '2026-04-27', meal_type: 'dinner', title: 'Ersetzt' });
  await createMeal({ date: '2026-04-27', meal_type: 'lunch', title: 'Anderer Typ' });
  await createMeal({ date: '2026-04-28', meal_type: 'dinner', title: 'Anderer Tag' });
  const r = await call('POST', '/apply-plan', {
    replace_existing: true,
    assignments: [{ date: '2026-04-27', meal_type: 'dinner', title: 'Neu' }],
  });
  assert.equal(r.status, 201);
  const rows = db.prepare(`SELECT date, meal_type, title FROM meals WHERE date IN ('2026-04-27', '2026-04-28') ORDER BY date, meal_type`).all()
    .map((m) => `${m.date} ${m.meal_type} ${m.title}`);
  assert.deepEqual(rows, [
    '2026-04-27 dinner Neu',
    '2026-04-27 lunch Anderer Typ',
    '2026-04-28 dinner Anderer Tag',
  ]);
});

// skip_occupied (Discussion #1380): ein Import (Mealie) soll nur LEERE Slots
// fuellen. "Besetzt" heisst: der Slot (date + meal_type) hat vor dem Aufruf
// mindestens eine Mahlzeit - eine gespeicherte oder ein noch nicht
// materialisiertes Vorkommen einer Wochenserie. Alle Tests hier meiden
// `lunch`, weil die Serien-Tests weiter unten unbegrenzte lunch-Serien anlegen.
const mealsIn = (d, type) => db.prepare('SELECT title FROM meals WHERE date = ? AND meal_type = ? ORDER BY id').all(d, type).map((m) => m.title);

test('POST /apply-plan mit skip_occupied: belegter Slot bleibt, leerer wird gefuellt, skipped nennt den Slot', async () => {
  await createMeal({ date: '2045-01-10', meal_type: 'dinner', title: 'Bestand' });
  const r = await call('POST', '/apply-plan', {
    skip_occupied: true,
    assignments: [
      { date: '2045-01-10', meal_type: 'dinner', title: 'Import belegt' },
      { date: '2045-01-10', meal_type: 'breakfast', title: 'Import leer' },
    ],
  });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.data.map((m) => m.title), ['Import leer']);
  assert.deepEqual(r.body.skipped, [{ index: 0, date: '2045-01-10', meal_type: 'dinner', reason: 'occupied' }]);
  assert.deepEqual(mealsIn('2045-01-10', 'dinner'), ['Bestand']);
  assert.deepEqual(mealsIn('2045-01-10', 'breakfast'), ['Import leer']);
});

test('POST /apply-plan mit skip_occupied: alles belegt -> 201, data leer, nichts geschrieben', async () => {
  await createMeal({ date: '2045-01-11', meal_type: 'snack', title: 'Bestand' });
  const r = await call('POST', '/apply-plan', {
    skip_occupied: true,
    assignments: [{ date: '2045-01-11', meal_type: 'snack', title: 'Import' }],
  });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.data, []);
  assert.deepEqual(r.body.skipped, [{ index: 0, date: '2045-01-11', meal_type: 'snack', reason: 'occupied' }]);
  assert.deepEqual(mealsIn('2045-01-11', 'snack'), ['Bestand']);
});

test('POST /apply-plan mit skip_occupied: mehrere Zuweisungen fuer denselben vorher leeren Slot werden alle angelegt', async () => {
  // "besetzt" zaehlt gegen den Stand VOR dem Aufruf - wie im additiven
  // Standardmodus landen beide; der erste angelegte Eintrag sperrt den zweiten nicht.
  const r = await call('POST', '/apply-plan', {
    skip_occupied: true,
    assignments: [
      { date: '2045-01-12', meal_type: 'dinner', title: 'Eins' },
      { date: '2045-01-12', meal_type: 'dinner', title: 'Zwei' },
    ],
  });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.length, 2);
  assert.deepEqual(r.body.skipped, []);
  assert.deepEqual(mealsIn('2045-01-12', 'dinner'), ['Eins', 'Zwei']);
});

test('POST /apply-plan mit skip_occupied: ein nicht materialisiertes Serienvorkommen belegt den Slot', async () => {
  const start = '2045-02-06';
  const until = addDays(start, 56);
  await createMeal({ date: start, meal_type: 'breakfast', title: 'Serie', repeat_weekly: true, repeat_until: until });
  const virtual = addDays(start, 21);
  const afterEnd = addDays(start, 63);
  const otherDay = addDays(start, 22);
  assert.deepEqual(mealsIn(virtual, 'breakfast'), [], 'Vorkommen ist noch keine Zeile');
  const r = await call('POST', '/apply-plan', {
    skip_occupied: true,
    assignments: [
      { date: virtual, meal_type: 'breakfast', title: 'Import Serie' },
      { date: virtual, meal_type: 'dinner', title: 'Import anderer Typ' },
      { date: otherDay, meal_type: 'breakfast', title: 'Import anderer Tag' },
      { date: afterEnd, meal_type: 'breakfast', title: 'Import nach Ende' },
    ],
  });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.skipped, [{ index: 0, date: virtual, meal_type: 'breakfast', reason: 'occupied' }]);
  assert.deepEqual(r.body.data.map((m) => m.title), ['Import anderer Typ', 'Import anderer Tag', 'Import nach Ende']);
  // Die Pruefung liest nur: sie materialisiert kein Vorkommen als Nebenwirkung.
  assert.deepEqual(mealsIn(virtual, 'breakfast'), []);
});

test('POST /apply-plan mit skip_occupied: ein geloeschtes Serienvorkommen belegt nicht, ein verschobenes nur seinen neuen Slot', async () => {
  const start = '2045-04-03';
  const until = addDays(start, 56);
  await createMeal({ date: start, meal_type: 'snack', title: 'Serie', repeat_weekly: true, repeat_until: until });
  const deletedDay = addDays(start, 7);
  const retypedDay = addDays(start, 14);
  await call('GET', `/?week=${deletedDay}`);
  await call('GET', `/?week=${retypedDay}`);
  const occ = (d) => db.prepare(`SELECT id FROM meals WHERE date = ? AND meal_type = 'snack' AND recurrence_template_id IS NOT NULL`).get(d).id;
  assert.equal((await call('DELETE', `/${occ(deletedDay)}`)).status, 204);
  assert.equal((await call('PUT', `/${occ(retypedDay)}`, { meal_type: 'dinner' })).status, 200);

  const r = await call('POST', '/apply-plan', {
    skip_occupied: true,
    assignments: [
      { date: deletedDay, meal_type: 'snack', title: 'Import geloescht' },
      { date: retypedDay, meal_type: 'snack', title: 'Import alter Typ' },
      { date: retypedDay, meal_type: 'dinner', title: 'Import neuer Typ' },
    ],
  });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.data.map((m) => m.title), ['Import geloescht', 'Import alter Typ']);
  assert.deepEqual(r.body.skipped, [{ index: 2, date: retypedDay, meal_type: 'dinner', reason: 'occupied' }]);
});

test('POST /apply-plan mit skip_occupied: das Vorkommen GENAU am repeat_until-Tag belegt, eine Woche danach nicht', async () => {
  // repeat_until ist die letzte Wiederholung EINSCHLIESSLICH (#619). Galt der
  // Grenztag als frei, landete der Import dort, und das Aufschlagen der Woche
  // legte die Serienmahlzeit daneben.
  const start = '2045-06-05';
  const until = addDays(start, 28);
  await createMeal({ date: start, meal_type: 'dinner', title: 'Serie', repeat_weekly: true, repeat_until: until });
  const r = await call('POST', '/apply-plan', {
    skip_occupied: true,
    assignments: [
      { date: until, meal_type: 'dinner', title: 'Import am Ende' },
      { date: addDays(until, 7), meal_type: 'dinner', title: 'Import danach' },
    ],
  });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.skipped, [{ index: 0, date: until, meal_type: 'dinner', reason: 'occupied' }]);
  assert.deepEqual(r.body.data.map((m) => m.title), ['Import danach']);
  await call('GET', `/?week=${until}`);
  assert.deepEqual(mealsIn(until, 'dinner'), ['Serie']);
});

test('POST /apply-plan mit skip_occupied: ein per Datum verschobenes Vorkommen gibt den alten Slot frei und belegt den neuen', async () => {
  const start = '2045-08-07';
  const until = addDays(start, 28);
  await createMeal({ date: start, meal_type: 'breakfast', title: 'Serie', repeat_weekly: true, repeat_until: until });
  const oldDay = addDays(start, 14);
  const newDay = addDays(oldDay, 2);
  await call('GET', `/?week=${oldDay}`);
  const occ = db.prepare(`SELECT id FROM meals WHERE date = ? AND meal_type = 'breakfast' AND recurrence_template_id IS NOT NULL`).get(oldDay).id;
  assert.equal((await call('PUT', `/${occ}`, { date: newDay })).status, 200);

  const r = await call('POST', '/apply-plan', {
    skip_occupied: true,
    assignments: [
      { date: oldDay, meal_type: 'breakfast', title: 'Import alter Tag' },
      { date: newDay, meal_type: 'breakfast', title: 'Import neuer Tag' },
    ],
  });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.data.map((m) => m.title), ['Import alter Tag']);
  assert.deepEqual(r.body.skipped, [{ index: 1, date: newDay, meal_type: 'breakfast', reason: 'occupied' }]);
  await call('GET', `/?week=${oldDay}`);
  assert.deepEqual(mealsIn(oldDay, 'breakfast'), ['Import alter Tag'], 'die Ausnahme haelt: keine Serienmahlzeit am alten Tag');
});

test('POST /apply-plan: skip_occupied, das kein Boolean ist -> 400 statt still additiv', async () => {
  await createMeal({ date: '2045-01-15', meal_type: 'dinner', title: 'Bestand' });
  for (const value of ['true', 1, null, 'yes']) {
    const r = await call('POST', '/apply-plan', {
      skip_occupied: value,
      assignments: [{ date: '2045-01-15', meal_type: 'dinner', title: 'Import' }],
    });
    assert.equal(r.status, 400, `skip_occupied: ${JSON.stringify(value)}`);
    // Seit #2810 das Schema vor der Route; das Feld ist benannt.
    assert.ok(r.body.fields.some((/** @type {any} */ f) => f.path === 'body/skip_occupied'), JSON.stringify(r.body));
  }
  assert.deepEqual(mealsIn('2045-01-15', 'dinner'), ['Bestand']);
});

test('POST /apply-plan: skip_occupied und replace_existing zugleich -> 400, nichts geschrieben', async () => {
  await createMeal({ date: '2045-01-13', meal_type: 'dinner', title: 'Bestand' });
  const r = await call('POST', '/apply-plan', {
    skip_occupied: true,
    replace_existing: true,
    assignments: [{ date: '2045-01-13', meal_type: 'dinner', title: 'Import' }],
  });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /skip_occupied/);
  assert.deepEqual(mealsIn('2045-01-13', 'dinner'), ['Bestand']);
});

test('POST /apply-plan ohne skip_occupied: Antwort unveraendert, kein skipped-Feld, belegter Slot bekommt Zuwachs', async () => {
  await createMeal({ date: '2045-01-14', meal_type: 'dinner', title: 'Bestand' });
  for (const body of [{}, { skip_occupied: false }]) {
    const r = await call('POST', '/apply-plan', {
      ...body,
      assignments: [{ date: '2045-01-14', meal_type: 'dinner', title: 'Neu' }],
    });
    assert.equal(r.status, 201);
    assert.deepEqual(Object.keys(r.body), ['data']);
    assert.equal(r.body.data.length, 1);
  }
  assert.deepEqual(mealsIn('2045-01-14', 'dinner'), ['Bestand', 'Neu', 'Neu']);
});

// --------------------------------------------------------------------------
// PUT /:id
// --------------------------------------------------------------------------
test('PUT /:id: unbekannte ID → 404', async () => {
  const r = await call('PUT', '/999999', { title: 'X' });
  assert.equal(r.status, 404);
});

test('PUT /:id: ungültiger meal_type → 400', async () => {
  const m = (await createMeal({ date: '2026-05-04', title: 'Edit' })).body.data;
  const r = await call('PUT', `/${m.id}`, { meal_type: 'brunch' });
  assert.equal(r.status, 400);
});

test('PUT /:id: unbekannte recipe_id → 400', async () => {
  const m = (await createMeal({ date: '2026-05-05', title: 'Edit2' })).body.data;
  const r = await call('PUT', `/${m.id}`, { recipe_id: 99999 });
  assert.equal(r.status, 400);
});

test('PUT /:id: Felder werden persistiert', async () => {
  const m = (await createMeal({ date: '2026-05-06', title: 'Vorher', notes: 'a' })).body.data;
  const r = await call('PUT', `/${m.id}`, { title: 'Nachher', notes: 'b', recipe_id: RECIPE });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.title, 'Nachher');
  const row = db.prepare('SELECT title, notes, recipe_id FROM meals WHERE id = ?').get(m.id);
  assert.equal(row.title, 'Nachher');
  assert.equal(row.notes, 'b');
  assert.equal(row.recipe_id, RECIPE);
});

test('PUT /:id?scope=series: schreibt Template + alle Instanzen + ersetzt Zutaten', async () => {
  const created = (await createMeal({ date: '2026-07-06', title: 'Serie', repeat_weekly: true, ingredients: [{ name: 'Alt' }] })).body.data;
  const tplId = created.recurrence_template_id;
  // zweite Instanz materialisieren
  const next = addDays('2026-07-06', 7);
  await call('GET', `/?week=${next}`);
  const r = await call('PUT', `/${created.id}?scope=series`, { title: 'Serie-Neu', ingredients: [{ name: 'Neu1' }, { name: 'Neu2' }] });
  assert.equal(r.status, 200);
  const tpl = db.prepare('SELECT title FROM meal_recurrence_templates WHERE id = ?').get(tplId);
  assert.equal(tpl.title, 'Serie-Neu');
  const instTitles = db.prepare('SELECT DISTINCT title FROM meals WHERE recurrence_template_id = ?').all(tplId);
  assert.deepEqual(instTitles.map((t) => t.title), ['Serie-Neu'], 'alle Instanzen umbenannt');
  const tplIng = db.prepare('SELECT COUNT(*) c FROM meal_recurrence_ingredients WHERE template_id = ?').get(tplId).c;
  assert.equal(tplIng, 2, 'Template-Zutaten ersetzt');
  const instIng = db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ?').get(created.id).c;
  assert.equal(instIng, 2, 'Instanz-Zutaten ersetzt');
});

test('PUT /:id: Datumsverschiebung einer Serien-Instanz erzeugt Ausnahme', async () => {
  const created = (await createMeal({ date: '2026-08-03', title: 'Move', repeat_weekly: true })).body.data;
  const tplId = created.recurrence_template_id;
  const r = await call('PUT', `/${created.id}`, { date: '2026-08-04' });
  assert.equal(r.status, 200);
  const exc = db.prepare('SELECT 1 FROM meal_recurrence_exceptions WHERE template_id = ? AND date = ?').get(tplId, '2026-08-03');
  assert.ok(exc, 'Ausnahme für Original-Datum angelegt');
  const row = db.prepare('SELECT date FROM meals WHERE id = ?').get(created.id);
  assert.equal(row.date, '2026-08-04', 'Instanz verschoben');
});

// --------------------------------------------------------------------------
// DELETE /:id
// --------------------------------------------------------------------------
test('DELETE /:id: unbekannte ID → 404', async () => {
  const r = await call('DELETE', '/999999');
  assert.equal(r.status, 404);
});

test('DELETE /:id: löscht Mahlzeit + Zutaten (CASCADE)', async () => {
  const m = (await createMeal({ date: '2026-05-11', title: 'Del', ingredients: [{ name: 'Z' }] })).body.data;
  const r = await call('DELETE', `/${m.id}`);
  assert.equal(r.status, 204);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meals WHERE id = ?').get(m.id).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ?').get(m.id).c, 0);
});

test('DELETE /:id einer Serien-Instanz erzeugt Ausnahme statt Neu-Materialisierung', async () => {
  const created = (await createMeal({ date: '2026-09-07', title: 'DelSerie', repeat_weekly: true })).body.data;
  const tplId = created.recurrence_template_id;
  const r = await call('DELETE', `/${created.id}`);
  assert.equal(r.status, 204);
  const exc = db.prepare('SELECT 1 FROM meal_recurrence_exceptions WHERE template_id = ? AND date = ?').get(tplId, '2026-09-07');
  assert.ok(exc, 'Ausnahme angelegt');
  // erneutes Laden der Woche materialisiert die Instanz NICHT erneut
  await call('GET', '/?week=2026-09-07');
  const cnt = db.prepare('SELECT COUNT(*) c FROM meals WHERE recurrence_template_id = ? AND date = ?').get(tplId, '2026-09-07').c;
  assert.equal(cnt, 0, 'keine Neu-Materialisierung nach Ausnahme');
});

// --------------------------------------------------------------------------
// Wiederholungs-Grenze (#619)
// --------------------------------------------------------------------------
test('POST / mit repeat_until: Template trägt end_date, Materialisierung hört dort auf', async () => {
  const start = '2041-03-04';
  const until = addDays(start, 7); // genau eine weitere Wiederholung
  const created = (await createMeal({ date: start, title: 'Begrenzt', repeat_weekly: true, repeat_until: until })).body.data;
  const tplId = created.recurrence_template_id;
  assert.equal(
    db.prepare('SELECT end_date FROM meal_recurrence_templates WHERE id = ?').get(tplId).end_date,
    until,
  );
  assert.equal(created.recurrence_end_date, until, 'Antwort nennt das Serien-Ende');

  await call('GET', `/?week=${until}`);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meals WHERE recurrence_template_id = ? AND date = ?').get(tplId, until).c, 1);

  // Die Woche NACH dem Ende bleibt leer - genau das fehlte in #619
  const beyond = addDays(start, 14);
  await call('GET', `/?week=${beyond}`);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meals WHERE recurrence_template_id = ? AND date = ?').get(tplId, beyond).c, 0);
});

test('POST /: repeat_until vor dem Datum → 400', async () => {
  const r = await createMeal({ date: '2041-04-01', repeat_weekly: true, repeat_until: '2041-03-01' });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /repeat_until must not be before date/);
});

test('POST /: repeat_until ohne repeat_weekly bleibt folgenlos', async () => {
  const r = await createMeal({ date: '2041-04-08', title: 'Einmalig', repeat_until: '2041-04-01' });
  assert.equal(r.status, 201, 'kein Fehler, weil ohne Serie kein Ende existiert');
  assert.equal(r.body.data.recurrence_template_id, null);
});

test('PUT /:id?scope=series mit repeat_until: kürzt die Serie und räumt spätere Instanzen ab', async () => {
  const start = '2041-05-06';
  const created = (await createMeal({ date: start, title: 'Kürzen', repeat_weekly: true })).body.data;
  const tplId = created.recurrence_template_id;
  const week2 = addDays(start, 7);
  const week3 = addDays(start, 14);
  await call('GET', `/?week=${week2}`);
  await call('GET', `/?week=${week3}`);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meals WHERE recurrence_template_id = ?').get(tplId).c, 3);

  const r = await call('PUT', `/${created.id}?scope=series`, { repeat_until: week2 });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT end_date FROM meal_recurrence_templates WHERE id = ?').get(tplId).end_date, week2);
  const dates = db.prepare('SELECT date FROM meals WHERE recurrence_template_id = ? ORDER BY date').all(tplId).map((m) => m.date);
  assert.deepEqual(dates, [start, week2], 'Instanz hinter dem Ende entfernt');

  // Und sie kommt nicht zurück
  await call('GET', `/?week=${week3}`);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meals WHERE recurrence_template_id = ? AND date = ?').get(tplId, week3).c, 0);
});

test('PUT /:id?scope=series mit leerem repeat_until: Serie läuft wieder unbegrenzt', async () => {
  const start = '2041-06-03';
  const until = addDays(start, 7);
  const created = (await createMeal({ date: start, title: 'Entgrenzen', repeat_weekly: true, repeat_until: until })).body.data;
  const tplId = created.recurrence_template_id;

  const r = await call('PUT', `/${created.id}?scope=series`, { repeat_until: '' });
  assert.equal(r.status, 200);
  assert.equal(db.prepare('SELECT end_date FROM meal_recurrence_templates WHERE id = ?').get(tplId).end_date, null);

  const beyond = addDays(start, 14);
  await call('GET', `/?week=${beyond}`);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meals WHERE recurrence_template_id = ? AND date = ?').get(tplId, beyond).c, 1);
});

test('PUT /:id?scope=series: repeat_until vor Serienbeginn → 400', async () => {
  const created = (await createMeal({ date: '2041-07-01', title: 'Zu früh', repeat_weekly: true })).body.data;
  const r = await call('PUT', `/${created.id}?scope=series`, { repeat_until: '2041-06-01' });
  assert.equal(r.status, 400);
});

test('DELETE /:id?scope=future: beendet die Serie ab diesem Termin, Vergangenes bleibt', async () => {
  const start = '2041-08-05';
  const created = (await createMeal({ date: start, title: 'AbHier', repeat_weekly: true })).body.data;
  const tplId = created.recurrence_template_id;
  const week2 = addDays(start, 7);
  const week3 = addDays(start, 14);
  await call('GET', `/?week=${week2}`);
  await call('GET', `/?week=${week3}`);

  const second = db.prepare('SELECT id FROM meals WHERE recurrence_template_id = ? AND date = ?').get(tplId, week2);
  const r = await call('DELETE', `/${second.id}?scope=future`);
  assert.equal(r.status, 204);

  const dates = db.prepare('SELECT date FROM meals WHERE recurrence_template_id = ? ORDER BY date').all(tplId).map((m) => m.date);
  assert.deepEqual(dates, [start], 'nur der Termin vor dem Schnitt bleibt');
  assert.equal(
    db.prepare('SELECT end_date FROM meal_recurrence_templates WHERE id = ?').get(tplId).end_date,
    addDays(week2, -1),
  );

  // Kein Nachwachsen mehr - der Kern von #619
  await call('GET', `/?week=${week2}`);
  await call('GET', `/?week=${week3}`);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meals WHERE recurrence_template_id = ?').get(tplId).c, 1);
});

test('DELETE /:id?scope=future auf dem ersten Termin entfernt die Vorlage ganz', async () => {
  const start = '2041-09-02';
  const created = (await createMeal({ date: start, title: 'AbStart', repeat_weekly: true })).body.data;
  const tplId = created.recurrence_template_id;
  await call('GET', `/?week=${addDays(start, 7)}`);

  const r = await call('DELETE', `/${created.id}?scope=future`);
  assert.equal(r.status, 204);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meal_recurrence_templates WHERE id = ?').get(tplId).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meals WHERE recurrence_template_id = ?').get(tplId).c, 0);
});

test('DELETE /:id?scope=future ohne Serie löscht nur die Mahlzeit', async () => {
  const m = (await createMeal({ date: '2041-10-07', title: 'Solo' })).body.data;
  const r = await call('DELETE', `/${m.id}?scope=future`);
  assert.equal(r.status, 204);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meals WHERE id = ?').get(m.id).c, 0);
});

test('DELETE /:id?scope=series: entfernt alle Instanzen + Template', async () => {
  const created = (await createMeal({ date: '2026-10-05', title: 'GanzeSerie', repeat_weekly: true })).body.data;
  const tplId = created.recurrence_template_id;
  await call('GET', `/?week=${addDays('2026-10-05', 7)}`); // zweite Instanz
  const r = await call('DELETE', `/${created.id}?scope=series`);
  assert.equal(r.status, 204);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meals WHERE recurrence_template_id = ?').get(tplId).c, 0);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meal_recurrence_templates WHERE id = ?').get(tplId).c, 0);
});

// --------------------------------------------------------------------------
// Zutaten-CRUD
// --------------------------------------------------------------------------
test('POST /:id/ingredients: unbekannte Mahlzeit → 404', async () => {
  const r = await call('POST', '/999999/ingredients', { name: 'X' });
  assert.equal(r.status, 404);
});

test('POST /:id/ingredients: fehlender Name → 400', async () => {
  const m = (await createMeal({ date: '2026-05-18', title: 'Ing' })).body.data;
  const r = await call('POST', `/${m.id}/ingredients`, { name: '   ' });
  assert.equal(r.status, 400);
});

test('POST /:id/ingredients: fügt Zutat hinzu', async () => {
  const m = (await createMeal({ date: '2026-05-19', title: 'Ing2' })).body.data;
  const r = await call('POST', `/${m.id}/ingredients`, { name: 'Mehl', quantity: '500g', category: 'Backen' });
  assert.equal(r.status, 201);
  assert.equal(r.body.data.name, 'Mehl');
  assert.equal(r.body.data.quantity, '500g');
  assert.equal(r.body.data.category, 'Backen');
});

test('PATCH /ingredients/:ingId: unbekannt → 404', async () => {
  const r = await call('PATCH', '/ingredients/999999', { name: 'X' });
  assert.equal(r.status, 404);
});

test('PATCH /ingredients/:ingId: setzt on_shopping_list-Flag + Menge', async () => {
  const m = (await createMeal({ date: '2026-05-20', title: 'Ing3', ingredients: [{ name: 'Salz', quantity: '1TL' }] })).body.data;
  const ingId = m.ingredients[0].id;
  const r = await call('PATCH', `/ingredients/${ingId}`, { on_shopping_list: true, quantity: '2TL' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.on_shopping_list, 1);
  assert.equal(r.body.data.quantity, '2TL');
});

test('DELETE /ingredients/:ingId: unbekannt → 404', async () => {
  const r = await call('DELETE', '/ingredients/999999');
  assert.equal(r.status, 404);
});

test('DELETE /ingredients/:ingId: löscht Zutat', async () => {
  const m = (await createMeal({ date: '2026-05-21', title: 'Ing4', ingredients: [{ name: 'Pfeffer' }] })).body.data;
  const ingId = m.ingredients[0].id;
  const r = await call('DELETE', `/ingredients/${ingId}`);
  assert.equal(r.status, 204);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE id = ?').get(ingId).c, 0);
});

// --------------------------------------------------------------------------
// Transfer: Zutaten → Einkaufsliste
// --------------------------------------------------------------------------
test('POST /:id/to-shopping-list: unbekannte Mahlzeit → 404', async () => {
  const r = await call('POST', '/999999/to-shopping-list', { listId: LIST });
  assert.equal(r.status, 404);
});

test('POST /:id/to-shopping-list: fehlende listId → 400', async () => {
  const m = (await createMeal({ date: '2026-06-01', title: 'T', ingredients: [{ name: 'A' }] })).body.data;
  const r = await call('POST', `/${m.id}/to-shopping-list`, {});
  assert.equal(r.status, 400);
});

test('POST /:id/to-shopping-list: unbekannte Liste → 404', async () => {
  const m = (await createMeal({ date: '2026-06-02', title: 'T2', ingredients: [{ name: 'A' }] })).body.data;
  const r = await call('POST', `/${m.id}/to-shopping-list`, { listId: 999999 });
  assert.equal(r.status, 404);
});

test('POST /:id/to-shopping-list: überträgt nur offene, markiert sie, idempotent', async () => {
  const m = (await createMeal({ date: '2026-06-03', title: 'T3', ingredients: [{ name: 'Ei' }, { name: 'Butter' }] })).body.data;
  const r1 = await call('POST', `/${m.id}/to-shopping-list`, { listId: LIST });
  assert.equal(r1.status, 200);
  assert.equal(r1.body.data.transferred, 2);
  const items = db.prepare('SELECT name, added_from_meal FROM shopping_items WHERE list_id = ? AND added_from_meal = ?').all(LIST, m.id);
  assert.equal(items.length, 2);
  const open = db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ? AND on_shopping_list = 0').get(m.id).c;
  assert.equal(open, 0, 'alle als übertragen markiert');
  // zweiter Aufruf überträgt nichts
  const r2 = await call('POST', `/${m.id}/to-shopping-list`, { listId: LIST });
  assert.equal(r2.body.data.transferred, 0);
  assert.deepEqual(r2.body.data.added_ids, []);
});

test('POST /:id/to-shopping-list und /week-to-shopping-list: mehr Zutaten, als ein Rueckgaengig fasst, sind 400 vor dem Schreiben (#2810)', async () => {
  // Gespeicherte Altdaten koennen mehr Zutaten tragen als das Schema heute nimmt.
  const { MAX_SHOPPING_ITEMS } = await import('../server/openapi/array-limits.js');
  const meal = Number(db.prepare(`INSERT INTO meals (date, meal_type, title, created_by) VALUES ('2034-03-01', 'dinner', 'Riesig', ?)`).run(U).lastInsertRowid);
  const ins = db.prepare(`INSERT INTO meal_ingredients (meal_id, name, quantity, category) VALUES (?, ?, NULL, 'Sonstiges')`);
  db.transaction(() => { for (let i = 0; i <= MAX_SHOPPING_ITEMS; i++) ins.run(meal, `Zutat ${i}`); })();
  const before = db.prepare('SELECT COUNT(*) c FROM shopping_items WHERE list_id = ?').get(LIST).c;
  const expected = {
    error: `A transfer takes at most ${MAX_SHOPPING_ITEMS} ingredients at a time.`, code: 400,
    reason: 'kitchen_transfer_too_large', params: { limit: MAX_SHOPPING_ITEMS },
  };
  const one = await call('POST', `/${meal}/to-shopping-list`, { listId: LIST });
  assert.deepEqual([one.status, one.body], [400, expected]);
  const week = await call('POST', '/week-to-shopping-list', { listId: LIST, week: '2034-03-01' });
  assert.deepEqual([week.status, week.body], [400, expected]);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM shopping_items WHERE list_id = ?').get(LIST).c, before, 'kein Artikel');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ? AND on_shopping_list = 1').get(meal).c, 0, 'keine Zutat markiert');
  db.prepare('DELETE FROM meals WHERE id = ?').run(meal);
});

/**
 * Beim Mahlzeit-Pfad gehört das `on_shopping_list`-Flag zum Übertrag.
 *
 * Wer nur die Einkaufsartikel löscht, lässt die Zutaten für immer als „schon
 * übertragen" zurück - weder auf der Liste noch erneut übertragbar. Genau
 * deshalb läuft die Rücknahme über einen eigenen Endpunkt und nicht über N
 * DELETEs (Audit 2026-07-30, P1-B).
 */
test('POST /:id/to-shopping-list: das Undo nimmt Artikel UND Zutaten-Flag zurück', async () => {
  const m = (await createMeal({
    date: '2026-06-04', title: 'Undo', ingredients: [{ name: 'Hafer' }, { name: 'Zimt' }],
  })).body.data;
  db.prepare('INSERT INTO shopping_items (list_id, name) VALUES (?, ?)').run(LIST, 'Fremd');

  const r = await call('POST', `/${m.id}/to-shopping-list`, { listId: LIST });
  assert.equal(r.body.data.transferred, 2);
  assert.equal(r.body.data.added_ids.length, 2);

  const undo = await call('POST', '/shopping/items/undo-transfer', { ids: r.body.data.added_ids });
  assert.equal(undo.body.data.removed, 2);

  assert.equal(
    db.prepare('SELECT COUNT(*) c FROM shopping_items WHERE added_from_meal = ?').get(m.id).c, 0,
    'die erzeugten Artikel sind weg',
  );
  assert.equal(
    db.prepare('SELECT COUNT(*) c FROM shopping_items WHERE list_id = ? AND name = ?').get(LIST, 'Fremd').c, 1,
    'der Fremdartikel bleibt unberührt',
  );
  assert.equal(
    db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ? AND on_shopping_list = 0').get(m.id).c, 2,
    'die Zutaten sind wieder offen',
  );

  // Der Beweis, dass die Rücknahme vollständig war: derselbe Transfer geht erneut.
  const again = await call('POST', `/${m.id}/to-shopping-list`, { listId: LIST });
  assert.equal(again.body.data.transferred, 2);
});

test('POST /week-to-shopping-list: fehlende listId → 400', async () => {
  const r = await call('POST', '/week-to-shopping-list', { week: '2026-06-15' });
  assert.equal(r.status, 400);
});

test('POST /week-to-shopping-list: ungültige Woche → 400', async () => {
  const r = await call('POST', '/week-to-shopping-list', { listId: LIST, week: 'foo' });
  assert.equal(r.status, 400);
});

test('POST /week-to-shopping-list: unbekannte Liste → 404', async () => {
  const r = await call('POST', '/week-to-shopping-list', { listId: 999999, week: '2026-06-15' });
  assert.equal(r.status, 404);
});

test('POST /week-to-shopping-list: überträgt offene Zutaten der ganzen Woche', async () => {
  // eigene, unberührte Woche
  await createMeal({ date: '2026-11-02', meal_type: 'lunch', title: 'W1', ingredients: [{ name: 'Nudeln' }] });
  await createMeal({ date: '2026-11-04', meal_type: 'dinner', title: 'W2', ingredients: [{ name: 'Soße' }, { name: 'Käse' }] });
  const r = await call('POST', '/week-to-shopping-list', { listId: LIST, week: '2026-11-02' });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.transferred, 3);
  // erneut → 0
  const r2 = await call('POST', '/week-to-shopping-list', { listId: LIST, week: '2026-11-02' });
  assert.equal(r2.body.data.transferred, 0);
});

test.after(() => server.close());

// --------------------------------------------------------------------------
// Transfer-Fallback: Mahlzeit aus Rezept ohne eigene Zutaten
// --------------------------------------------------------------------------

const RECIPE_WITH_ING = db.prepare(`INSERT INTO recipes (title, created_by) VALUES ('Curry', ?)`).run(U).lastInsertRowid;
db.prepare(`INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (?, 'Reis', '250 g', 'Grundnahrung')`).run(RECIPE_WITH_ING);
db.prepare(`INSERT INTO recipe_ingredients (recipe_id, name, quantity) VALUES (?, 'Kokosmilch', '400 ml')`).run(RECIPE_WITH_ING);

test('GET /: rezeptbasierte Mahlzeit ohne eigene Zutaten meldet recipe_ingredient_count', async () => {
  await createMeal({ date: '2026-10-05', title: 'Curry-Abend', recipe_id: RECIPE_WITH_ING });
  const r = await call('GET', '/?week=2026-10-05');
  const meal = r.body.data.find((m) => m.title === 'Curry-Abend');
  assert.equal(meal.ingredients.length, 0, 'keine virtuellen Zutaten im Array');
  assert.equal(meal.recipe_ingredient_count, 2, 'aber die Zahl ist bekannt');
});

test('GET /: Mahlzeit mit eigenen Zutaten meldet recipe_ingredient_count 0', async () => {
  await createMeal({
    date: '2026-10-06', title: 'Eigenbau', recipe_id: RECIPE_WITH_ING,
    ingredients: [{ name: 'Nudeln' }],
  });
  const r = await call('GET', '/?week=2026-10-05');
  const meal = r.body.data.find((m) => m.title === 'Eigenbau');
  assert.equal(meal.ingredients.length, 1);
  assert.equal(meal.recipe_ingredient_count, 0, 'eigene Zutaten haben Vorrang');
});

test('POST /:id/to-shopping-list: materialisiert Rezeptzutaten und überträgt sie', async () => {
  const m = (await createMeal({ date: '2026-10-07', title: 'Curry-Transfer', recipe_id: RECIPE_WITH_ING })).body.data;
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ?').get(m.id).c, 0);

  const r = await call('POST', `/${m.id}/to-shopping-list`, { listId: LIST });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.transferred, 2);

  const copied = db.prepare('SELECT name, quantity, category, on_shopping_list FROM meal_ingredients WHERE meal_id = ? ORDER BY id').all(m.id);
  assert.equal(copied.length, 2, 'Rezeptzutaten wurden zu echten meal_ingredients');
  assert.equal(copied[0].name, 'Reis');
  assert.equal(copied[0].quantity, '250 g');
  assert.equal(copied[0].category, 'Grundnahrung');
  assert.equal(copied[1].category, 'Sonstiges', 'Default greift wie bei eigenen Zutaten');
  assert.ok(copied.every((c) => c.on_shopping_list === 1), 'alle als übertragen markiert');

  const items = db.prepare('SELECT name FROM shopping_items WHERE list_id = ? AND added_from_meal = ?').all(LIST, m.id);
  assert.equal(items.length, 2);
});

test('POST /:id/to-shopping-list: materialisiert nicht erneut nach vollständigem Transfer', async () => {
  const m = (await createMeal({ date: '2026-10-08', title: 'Curry-Zweitlauf', recipe_id: RECIPE_WITH_ING })).body.data;
  await call('POST', `/${m.id}/to-shopping-list`, { listId: LIST });

  const second = await call('POST', `/${m.id}/to-shopping-list`, { listId: LIST });
  assert.equal(second.body.data.transferred, 0);
  assert.equal(
    db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ?').get(m.id).c, 2,
    'keine Duplikate durch zweite Materialisierung',
  );
});

test('POST /:id/to-shopping-list: eigene Zutaten schließen die Rezeptzutaten aus', async () => {
  const m = (await createMeal({
    date: '2026-10-09', title: 'Nur-Eigen', recipe_id: RECIPE_WITH_ING,
    ingredients: [{ name: 'Brot' }],
  })).body.data;

  const r = await call('POST', `/${m.id}/to-shopping-list`, { listId: LIST });
  assert.equal(r.body.data.transferred, 1, 'nur die eigene Zutat, kein Reis/Kokosmilch');
  const names = db.prepare('SELECT name FROM meal_ingredients WHERE meal_id = ?').all(m.id).map((i) => i.name);
  assert.deepEqual(names, ['Brot']);
});

test('POST /:id/to-shopping-list: Mahlzeit ohne Rezept und ohne Zutaten → 0 übertragen', async () => {
  const m = (await createMeal({ date: '2026-10-10', title: 'Leer' })).body.data;
  const r = await call('POST', `/${m.id}/to-shopping-list`, { listId: LIST });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.transferred, 0);
});

// --------------------------------------------------------------------------
// R23 (D2): EINE Dublettenregel an allen Uebergaben in den Einkauf
//
// Gemessen vor R23 (Critique G3, P1): zwei Mahlzeiten aus demselben Rezept
// brachten "Zwiebeln" zweimal auf die Liste, der Wochenimport danach ein drittes
// Mal, und "Aus dem Essensplan" uebersah jede Mahlzeit, die aus einem Rezept
// geplant war (5 von 8, 27 Zutaten). Die Regel steht jetzt einmal in
// server/services/kitchen-handover.js; diese Faelle fahren sie ueber die Routen.
// --------------------------------------------------------------------------

const D2_RECIPE = db.prepare(`INSERT INTO recipes (title, created_by) VALUES ('Gulasch', ?)`).run(U).lastInsertRowid;
db.prepare(`INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (?, 'Zwiebeln', '2', 'Obst & Gemüse')`).run(D2_RECIPE);
db.prepare(`INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (?, 'Öl', '2 EL', 'Sonstiges')`).run(D2_RECIPE);

const d2List = (name) => db.prepare('INSERT INTO shopping_items (list_id, name) VALUES (?, ?)').run(
  db.prepare(`INSERT INTO shopping_lists (name, created_by) VALUES (?, ?)`).run(name, U).lastInsertRowid, '__seed__',
) && db.prepare('SELECT MAX(id) id FROM shopping_lists').get().id;
const openNames = (list) => db.prepare(
  "SELECT name FROM shopping_items WHERE list_id = ? AND is_checked = 0 AND name <> '__seed__' ORDER BY id",
).all(list).map((r) => r.name);

const openAmounts = (/** @type {any} */ list) => db.prepare(
  "SELECT quantity FROM shopping_items WHERE list_id = ? AND is_checked = 0 AND name <> '__seed__' ORDER BY id",
).all(list).map((/** @type {any} */ r) => r.quantity);

test('#2877 eine Mahlzeit erhoeht die Menge des offenen Artikels nach den Regeln eines Transfers', async () => {
  const cases = [
    // [on the list, from the meal, afterwards, counted as]
    ['200 g', '300 g', '500 g', 'updated'],
    ['2 Stück', '1 Stück', '3 stück', 'updated'],
    ['2', '1 Stück', '2 + 1 Stück', 'updated'],
    ['2 + 1 Stück', '3 Stück', '2 + 4 stück', 'updated'],
    ['etwas', 'etwas', '2 x etwas', 'updated'],
    [null, '300 g', '300 g', 'updated'],
    ['200 g', null, '200 g', 'skipped'],
    [null, null, null, 'skipped'],
    ['a'.repeat(99), '300 g', 'a'.repeat(99), 'skipped'],
    // An amount that cannot be read for certain is joined, never added up wrongly.
    ['1.000 g', '500 g', '1.000 g + 500 g', 'updated'],
    ['1,000 g', '1,000 g', '2 x 1,000 g', 'updated'],
    ['1.000 g + 500 g', '500 g', '1.000 g + 1000 g', 'updated'],
    ['0,250 kg', '0,250 kg', '0.5 kg', 'updated'],
    ['1 1/2 cup', '1 1/2 cup', '2 x 1 1/2 cup', 'updated'],
    ['1½ l', '1 l', '1½ l + 1 l', 'updated'],
    ['2-3', '2-3', '2 x 2-3', 'updated'],
    ['2 bis 3 Stück', '1 Stück', '2 bis 3 Stück + 1 Stück', 'updated'],
    ['1 kg 500 g', '1 kg', '1 kg 500 g + 1 kg', 'updated'],
    ['1 kg und 500 g', '1 kg und 500 g', '2 x 1 kg und 500 g', 'updated'],
    ['1\u20442 kg', '1\u20442 kg', '2 x 1\u20442 kg', 'updated'],
    ["1'000 g", '500 g', "1'000 g + 500 g", 'updated'],
    ['2…3', '2…3', '2 x 2…3', 'updated'],
    ['2...3', '2...3', '2 x 2...3', 'updated'],
    ['2 से 3', '2 से 3', '2 x 2 से 3', 'updated'],
    ['2 x 500 g', '1 x 500 g', '3 x 500 g', 'updated'],
  ];
  for (const [i, [present, incoming, expected, counted]] of cases.entries()) {
    const list = d2List(`2877-${i}`);
    db.prepare('INSERT INTO shopping_items (list_id, name, quantity) VALUES (?, ?, ?)').run(list, 'Speck', present);
    const meal = (await createMeal({ date: '2027-05-03', title: `S${i}`, ingredients: [{ name: ' speck ', quantity: incoming }] })).body.data;
    const { data } = (await call('POST', `/${meal.id}/to-shopping-list`, { listId: list })).body;
    assert.deepEqual(openAmounts(list), [expected], `${present} und ${incoming}`);
    assert.deepEqual([data.transferred, data.updated, data.skipped], [0, Number(counted === 'updated'), Number(counted === 'skipped')]);
    assert.equal(data.ingredient_ids.length, 1, 'die Zutat gilt als uebernommen');
    await call('POST', '/shopping/items/undo-transfer', { ids: [], ingredient_ids: data.ingredient_ids, updated_items: data.updated_items });
    assert.deepEqual(openAmounts(list), [present], 'das Undo stellt die alte Menge her');
  }
});

test('#2877 the same amount from meal after meal keeps growing, also one that is not summed', async () => {
  const cases = [
    ['1.000 g', ['1.000 g', '2 x 1.000 g', '3 x 1.000 g', '4 x 1.000 g', '5 x 1.000 g']],
    ['1/2 TL', ['1/2 TL', '2 x 1/2 TL', '3 x 1/2 TL', '4 x 1/2 TL', '5 x 1/2 TL']],
    ['etwas', ['etwas', '2 x etwas', '3 x etwas', '4 x etwas', '5 x etwas']],
    ['2x Dose', ['2x Dose', '4 x Dose', '6 x Dose', '8 x Dose', '10 x Dose']],
    ['0,5 x Bund', ['0,5 x Bund', '1 x Bund', '1.5 x Bund', '2 x Bund', '2.5 x Bund']],
    ['1.000 x Blatt', ['1.000 x Blatt', '2 x 1.000 x Blatt', '3 x 1.000 x Blatt', '4 x 1.000 x Blatt', '5 x 1.000 x Blatt']],
    ['2.5...3', ['2.5...3', '2 x 2.5...3', '3 x 2.5...3', '4 x 2.5...3', '5 x 2.5...3']],
    ['2 Stück', ['2 Stück', '4 stück', '6 stück', '8 stück', '10 stück']],
    ['2 x 500 g', ['2 x 500 g', '4 x 500 g', '6 x 500 g', '8 x 500 g', '10 x 500 g']],
  ];
  for (const [quantity, steps] of /** @type {[string, string[]][]} */ (cases)) {
    const list = d2List(`2877-again-${quantity}`);
    for (const [i, expected] of steps.entries()) {
      const meal = (await createMeal({ date: '2027-05-04', title: `R${i}`, ingredients: [{ name: 'Hefe', quantity }] })).body.data;
      await call('POST', `/${meal.id}/to-shopping-list`, { listId: list });
      assert.deepEqual(openAmounts(list), [expected], `${quantity}, meal ${i + 1}`);
    }
  }
});

test('#2877 ein abgehakter Artikel behaelt seine Menge, das Undo laesst eine spaetere Aenderung stehen', async () => {
  const list = d2List('2877-Undo');
  const add = db.prepare('INSERT INTO shopping_items (list_id, name, quantity, is_checked) VALUES (?, ?, ?, ?)');
  const checked = add.run(list, 'Mehl', '1 kg', 1).lastInsertRowid;
  const open = add.run(list, 'Speck', '200 g', 0).lastInsertRowid;
  const amount = (/** @type {any} */ id) => db.prepare('SELECT quantity FROM shopping_items WHERE id = ?').get(id)?.quantity;
  const meal = (await createMeal({
    date: '2027-05-04', title: 'Undo', ingredients: [{ name: 'Mehl', quantity: '500 g' }, { name: 'Speck', quantity: '100 g' }],
  })).body.data;
  const { data } = (await call('POST', `/${meal.id}/to-shopping-list`, { listId: list })).body;
  assert.equal(data.transferred, 1, 'das gekaufte Mehl wird wieder gebraucht');
  assert.equal(amount(checked), '500 g', 'the bought item is reopened with the new amount (#3968)');
  assert.deepEqual(data.added_ids, []);
  assert.deepEqual(data.updated_items, [{ id: Number(open), before: '200 g', after: '300 g' }]);

  db.prepare("UPDATE shopping_items SET quantity = '1 kg' WHERE id = ?").run(open);
  const undo = await call('POST', '/shopping/items/undo-transfer', { ids: data.added_ids, ingredient_ids: data.ingredient_ids, updated_items: data.updated_items, reopened_items: data.reopened_items });
  assert.deepEqual(undo.body.data, { removed: 0, restored: 1 });
  assert.equal(amount(checked), '1 kg');
  assert.equal(amount(open), '1 kg', 'was inzwischen jemand eingetragen hat, bleibt');
});

test('#2877 eine Serie speichern traegt eine uebertragene Zutat nicht ein zweites Mal ein', async () => {
  const list = d2List('2877-Serie');
  const meal = (await createMeal({
    date: '2027-06-07', title: 'Serie', repeat_weekly: true, repeat_until: '2027-06-07', ingredients: [{ name: 'Speck', quantity: '200 g' }],
  })).body.data;
  await call('POST', `/${meal.id}/to-shopping-list`, { listId: list });
  // The meal dialog sends all ingredients with every series save, here with a new title.
  const saved = await call('PUT', `/${meal.id}?scope=series`, {
    title: 'Serie 2', ingredients: [{ name: 'Speck', quantity: '200 g' }, { name: 'Ei', quantity: '2' }],
  });
  assert.deepEqual(saved.body.data.ingredients.map((/** @type {any} */ i) => [i.name, i.on_shopping_list]), [['Speck', 1], ['Ei', 0]]);
  const { data } = (await call('POST', `/${meal.id}/to-shopping-list`, { listId: list })).body;
  assert.deepEqual([data.transferred, data.updated], [1, 0]);
  assert.deepEqual(openAmounts(list), ['200 g', '2']);
});

test('#3814 undo leaves an ingredient marked whose amount somebody changed since; one whose item is gone is open again', async () => {
  const list = d2List('3814-marks');
  const add = db.prepare('INSERT INTO shopping_items (list_id, name, quantity) VALUES (?, ?, ?)');
  const [bacon, gone] = ['Speck', 'Mehl'].map((name) => Number(add.run(list, name, '200 g').lastInsertRowid));
  const plan = async (/** @type {string} */ title) => (await createMeal({
    date: '2027-05-05', title, ingredients: [{ name: ' speck', quantity: '100 g' }, { name: 'Mehl', quantity: '100 g' }, { name: 'Ei', quantity: '2' }],
  })).body.data;
  const [first, second] = [await plan('M1'), await plan('M2')];
  const one = (await call('POST', `/${first.id}/to-shopping-list`, { listId: list })).body.data;
  await call('POST', `/${second.id}/to-shopping-list`, { listId: list });
  db.prepare('DELETE FROM shopping_items WHERE id = ?').run(gone);

  const undo = await call('POST', '/shopping/items/undo-transfer', { ids: one.added_ids, ingredient_ids: one.ingredient_ids, updated_items: one.updated_items });
  assert.equal(undo.body.data.restored, 0);
  const amount = () => db.prepare('SELECT quantity FROM shopping_items WHERE id = ?').get(bacon).quantity;
  assert.equal(amount(), '400 g');
  assert.deepEqual(db.prepare('SELECT name, on_shopping_list FROM meal_ingredients WHERE meal_id = ? ORDER BY id').all(first.id)
    .map((/** @type {any} */ i) => [i.name, i.on_shopping_list]), [['speck', 1], ['Mehl', 0], ['Ei', 0]]);
  await call('POST', `/${first.id}/to-shopping-list`, { listId: list });
  assert.equal(amount(), '400 g', 'the 100 g are not added a second time');
});

test('#3814 saving a series keeps the ids of its ingredients, so an open undo still finds them', async () => {
  const list = d2List('3814-series');
  const meal = (await createMeal({
    date: '2027-06-08', title: 'Serie', repeat_weekly: true, repeat_until: '2027-06-08',
    ingredients: [{ name: 'Speck', quantity: '200 g' }, { name: 'Ei', quantity: '2' }, { name: 'Salz' }],
  })).body.data;
  const rows = () => db.prepare('SELECT id, name, quantity, on_shopping_list AS marked FROM meal_ingredients WHERE meal_id = ? ORDER BY position, id').all(meal.id)
    .map((/** @type {any} */ i) => [i.id, i.name, i.quantity, i.marked]);
  const [bacon, egg, salt] = rows().map((/** @type {any[]} */ i) => i[0]);
  const { data } = (await call('POST', `/${meal.id}/to-shopping-list`, { listId: list })).body;
  const save = (/** @type {unknown[]} */ ingredients) => call('PUT', `/${meal.id}?scope=series`, { ingredients });

  // Changed amount, renamed in place, one more at the end.
  await save([{ name: 'speck', quantity: '300 g' }, { name: 'Eier', quantity: '2' }, { name: 'Salz' }, { name: 'Öl' }]);
  const oil = rows()[3]?.[0];
  assert.deepEqual(rows(), [[bacon, 'speck', '300 g', 1], [egg, 'Eier', '2', 0], [salt, 'Salz', null, 1], [oil, 'Öl', null, 0]]);

  await call('POST', '/shopping/items/undo-transfer', { ids: data.added_ids, ingredient_ids: data.ingredient_ids });
  assert.deepEqual(openNames(list), []);
  assert.deepEqual(rows().map((/** @type {any[]} */ i) => i[3]), [0, 0, 0, 0], 'nothing stays marked');

  // One taken out: the rest keeps its ids. In a new order the marks stay by name.
  await save([{ name: 'speck' }, { name: 'Salz' }]);
  assert.deepEqual(rows().map((/** @type {any[]} */ i) => i[0]), [bacon, salt]);
  await call('POST', `/${meal.id}/to-shopping-list`, { listId: list });
  await save([{ name: 'Salz' }, { name: 'Pfeffer' }, { name: 'speck' }]);
  assert.deepEqual(rows().map((/** @type {any[]} */ i) => [i[1], i[3]]), [['Salz', 1], ['Pfeffer', 0], ['speck', 1]]);
});

test('#3856 saving a series in a new order keeps the ids, so an open undo unmarks its ingredients', async () => {
  const list = d2List('3856-order');
  const meal = (await createMeal({
    date: '2027-06-15', title: 'Tausch', repeat_weekly: true, repeat_until: '2027-06-22',
    ingredients: [{ name: 'Speck', quantity: '200 g' }, { name: 'Ei', quantity: '2' }],
  })).body.data;
  const later = (await call('GET', '/?week=2027-06-22')).body.data.find((/** @type {any} */ m) => m.title === 'Tausch');
  const rows = async (/** @type {string} */ week, /** @type {number} */ id) => (await call('GET', `/?week=${week}`)).body.data
    .find((/** @type {any} */ m) => m.id === id).ingredients.map((/** @type {any} */ i) => [i.id, i.name, i.on_shopping_list]);
  const [[bacon], [egg]] = await rows('2027-06-15', meal.id);
  const [[laterBacon], [laterEgg]] = await rows('2027-06-22', later.id);
  const { data } = (await call('POST', `/${meal.id}/to-shopping-list`, { listId: list })).body;

  const saved = await call('PUT', `/${meal.id}?scope=series`, { ingredients: [{ name: 'Ei', quantity: '2' }, { name: 'Speck', quantity: '200 g' }] });
  assert.deepEqual(saved.body.data.ingredients.map((/** @type {any} */ i) => i.name), ['Ei', 'Speck']);
  await call('POST', '/shopping/items/undo-transfer', { ids: data.added_ids, ingredient_ids: data.ingredient_ids });
  assert.deepEqual(openNames(list), []);
  assert.deepEqual(await rows('2027-06-15', meal.id), [[egg, 'Ei', 0], [bacon, 'Speck', 0]]);
  assert.deepEqual(await rows('2027-06-22', later.id), [[laterEgg, 'Ei', 0], [laterBacon, 'Speck', 0]], 'the other occurrence too');

  // An occurrence made from the series afterwards, and the list in the order of the save.
  await call('PUT', `/${meal.id}?scope=series`, { repeat_until: '2027-06-29' });
  const next = (await call('GET', '/?week=2027-06-29')).body.data.find((/** @type {any} */ m) => m.title === 'Tausch');
  assert.deepEqual(next.ingredients.map((/** @type {any} */ i) => i.name), ['Ei', 'Speck']);
  await call('POST', `/${meal.id}/to-shopping-list`, { listId: list });
  assert.deepEqual(openNames(list), ['Ei', 'Speck']);
});

test('#3856 reorder, rename and remove in one save; an added one stays last', async () => {
  const meal = (await createMeal({
    date: '2027-07-06', title: 'Umbau', repeat_weekly: true, repeat_until: '2027-07-06',
    ingredients: [{ name: 'Mehl' }, { name: 'Milch' }, { name: 'Zucker' }],
  })).body.data;
  const [flour, milk, sugar] = meal.ingredients.map((/** @type {any} */ i) => i.id);
  const save = async (/** @type {unknown[]} */ ingredients) => (await call('PUT', `/${meal.id}?scope=series`, { ingredients })).body.data
    .ingredients.map((/** @type {any} */ i) => [i.id, i.name]);

  assert.deepEqual(await save([{ name: 'Zucker' }, { name: 'Hafermilch' }]), [[sugar, 'Zucker'], [milk, 'Hafermilch']]);
  // Reverse, rotate and add at the front in one save keep every existing id.
  assert.deepEqual(await save([{ name: 'Knoblauch' }, { name: 'Hafermilch' }, { name: 'Zucker' }]).then((r) => r.map((/** @type {any[]} */ i) => i[1])),
    ['Knoblauch', 'Hafermilch', 'Zucker']);
  const garlic = (await call('GET', '/?week=2027-07-06')).body.data.find((/** @type {any} */ m) => m.id === meal.id).ingredients[0].id;
  assert.deepEqual(await save([{ name: 'Zucker' }, { name: 'Knoblauch' }, { name: 'Hafermilch' }]),
    [[sugar, 'Zucker'], [garlic, 'Knoblauch'], [milk, 'Hafermilch']]);
  assert.deepEqual(await save([{ name: 'Zucker' }, { name: 'Hafermilch' }]), [[sugar, 'Zucker'], [milk, 'Hafermilch']]);
  // New at the place of one that stays: a row of its own. The id of the removed one
  // is not given away, or an open dialog or undo would hit the new one.
  const [[soy, first], ...rest] = await save([{ name: 'Soja' }, { name: 'Zucker' }]);
  assert.deepEqual([first, rest], ['Soja', [[sugar, 'Zucker']]]);
  assert.ok(![flour, milk, sugar, garlic].includes(soy));
  // Both renamed after that swap: each row stays at its place, not in the order of the ids.
  await save([{ name: 'Zucker' }, { name: 'Soja' }]);
  assert.deepEqual(await save([{ name: 'Reis' }, { name: 'Salz' }]), [[sugar, 'Reis'], [soy, 'Salz']]);
  await save([{ name: 'Soja' }, { name: 'Zucker' }]);
  assert.ok(!(await save([{ name: 'Zucker' }])).some((/** @type {any[]} */ i) => i[0] === flour));
  await call('POST', `/${meal.id}/ingredients`, { name: 'Zimt' });
  const shown = (await call('GET', '/?week=2027-07-06')).body.data.find((/** @type {any} */ m) => m.id === meal.id).ingredients;
  assert.deepEqual(shown.map((/** @type {any} */ i) => i.name), ['Zucker', 'Zimt']);
});

test('#3856 two ingredients of one name keep their row and mark when swapped', async () => {
  const meal = (await createMeal({
    date: '2027-07-13', title: 'Zweimal', repeat_weekly: true, repeat_until: '2027-07-13',
    ingredients: [{ name: 'Ei', quantity: '2' }, { name: 'Ei', quantity: '3' }],
  })).body.data;
  const [two, three] = meal.ingredients.map((/** @type {any} */ i) => i.id);
  await call('PATCH', `/ingredients/${two}`, { quantity: '2', on_shopping_list: 1 });
  const saved = await call('PUT', `/${meal.id}?scope=series`, { ingredients: [{ name: 'Ei', quantity: '3' }, { name: 'Ei', quantity: '2' }] });
  assert.deepEqual(saved.body.data.ingredients.map((/** @type {any} */ i) => [i.id, i.quantity, i.on_shopping_list]),
    [[three, '3', 0], [two, '2', 1]]);
});

test('#3856 the ingredients a recipe meal gets keep the order of the recipe', async () => {
  const list = d2List('3856-recipe');
  const meal = (await createMeal({ date: '2027-07-20', title: 'Aus Rezept', recipe_id: D2_RECIPE })).body.data;
  await call('POST', `/${meal.id}/to-shopping-list`, { listId: list });
  await call('POST', `/${meal.id}/ingredients`, { name: 'Petersilie' });
  const shown = (await call('GET', '/?week=2027-07-20')).body.data.find((/** @type {any} */ m) => m.id === meal.id).ingredients;
  assert.deepEqual(shown.map((/** @type {any} */ i) => [i.name, i.position]), [['Zwiebeln', 0], ['Öl', 1], ['Petersilie', 2]]);
});

test('#3856 moving a meal and planning it again keep the order of its ingredients', async () => {
  const meal = (await createMeal({
    date: '2027-07-27', title: 'Umzug', repeat_weekly: true, repeat_until: '2027-07-27', ingredients: [{ name: 'B' }, { name: 'A' }],
  })).body.data;
  await call('PUT', `/${meal.id}?scope=series`, { ingredients: [{ name: 'A' }, { name: 'B' }] });
  const names = (/** @type {any} */ m) => m.ingredients.map((/** @type {any} */ i) => i.name);
  const moved = (await call('PUT', `/${meal.id}`, { date: '2027-07-28' })).body.data;
  assert.deepEqual(names(moved), ['A', 'B']);
  const planned = await call('POST', '/apply-plan', {
    assignments: [{ date: '2027-07-29', meal_type: 'lunch', title: 'Umzug', ingredients: moved.ingredients }],
  });
  assert.deepEqual(names(planned.body.data[0]), ['A', 'B']);
});

test('#3856 migration: the ingredients already there keep the order of their ids', () => {
  const migration = /** @type {any} */ (dbmod.MIGRATIONS.find((/** @type {any} */ m) => m.description.startsWith('meals: ingredients keep their id')));
  const old = new (/** @type {any} */ (db.constructor))(':memory:');
  try {
    dbmod.migrate(old, dbmod.MIGRATIONS.filter((/** @type {any} */ m) => m.version < migration.version));
    old.prepare(`INSERT INTO users (username, display_name, password_hash, role) VALUES ('m','M','x','member')`).run();
    old.prepare(`INSERT INTO meals (date, meal_type, title, created_by) VALUES ('2027-01-01', 'lunch', 'Alt', 1)`).run();
    const add = old.prepare('INSERT INTO meal_ingredients (meal_id, name) VALUES (1, ?)');
    for (const name of ['Zwiebel', 'Apfel', 'Mehl']) add.run(name);
    dbmod.migrate(old, [migration]);
    assert.deepEqual(old.prepare('SELECT name FROM meal_ingredients ORDER BY position, id').pluck().all(), ['Zwiebel', 'Apfel', 'Mehl']);
  } finally { old.close(); }
});

test('#3814 an amount longer than a field may be typed can go back', async () => {
  const list = d2List('3814-long');
  // One transfer joins the amounts of a name without a limit; the next one sums them up and is short again.
  const long = Array.from({ length: 20 }, (_, i) => `${i + 1} kg`).join(' + ');
  assert.ok(long.length > 100);
  db.prepare('INSERT INTO shopping_items (list_id, name, quantity) VALUES (?, ?, ?)').run(list, 'Reis', long);
  const meal = (await createMeal({ date: '2027-05-06', title: 'Lang', ingredients: [{ name: 'Reis', quantity: '1 kg' }] })).body.data;
  const { data } = (await call('POST', `/${meal.id}/to-shopping-list`, { listId: list })).body;
  assert.deepEqual(data.updated_items.map((/** @type {any} */ i) => [i.before, i.after]), [[long, '211 kg']]);
  const undo = await call('POST', '/shopping/items/undo-transfer', { ids: [], ingredient_ids: data.ingredient_ids, updated_items: data.updated_items });
  assert.equal(undo.status, 200, JSON.stringify(undo.body));
  assert.deepEqual(openAmounts(list), [long]);
});

test('#3814 an amount of more or longer parts than a transfer can leave is not taken apart', async () => {
  const list = d2List('3814-parts');
  const add = db.prepare('INSERT INTO shopping_items (list_id, name, quantity) VALUES (?, ?, ?)');
  const parts = (/** @type {number} */ count) => Array.from({ length: count }, () => '1 kg').join(' + ');
  add.run(list, 'Reis', parts(1000));
  add.run(list, 'Mehl', parts(1001));
  add.run(list, 'Salz', `1 ${'k'.repeat(119)}`);
  const meal = (await createMeal({ date: '2027-05-07', title: 'Teile', ingredients: [{ name: 'Reis', quantity: '1 kg' }, { name: 'Mehl', quantity: '1 kg' }, { name: 'Salz', quantity: '1 g' }] })).body.data;
  const { data } = (await call('POST', `/${meal.id}/to-shopping-list`, { listId: list })).body;
  assert.deepEqual([data.updated, data.skipped], [1, 2]);
  assert.deepEqual(openAmounts(list).map((/** @type {string} */ a) => a.length), ['1001 kg'.length, parts(1001).length, 121]);
});

test('D2 Mahlzeit-Karte: dieselbe Zutat aus zwei Mahlzeiten steht EINMAL da, Name normalisiert', async () => {
  const list = d2List('D2-Karte');
  // " öl " ist dieselbe Zutat wie "Öl": SQLites NOCASE kannte das "Ö" nicht.
  db.prepare('INSERT INTO shopping_items (list_id, name) VALUES (?, ?)').run(list, ' öl ');
  const a = (await createMeal({ date: '2027-01-04', title: 'G1', recipe_id: D2_RECIPE })).body.data;
  const b = (await createMeal({ date: '2027-01-05', title: 'G2', recipe_id: D2_RECIPE })).body.data;

  const first = await call('POST', `/${a.id}/to-shopping-list`, { listId: list });
  assert.equal(first.body.data.transferred, 1, 'nur die Zwiebeln, das Öl stand schon da');
  assert.equal(first.body.data.updated, 1, 'das Öl bekommt seine Menge (#2877)');
  assert.equal(first.body.data.skipped, 0);

  const second = await call('POST', `/${b.id}/to-shopping-list`, { listId: list });
  assert.equal(second.body.data.transferred, 0, 'die zweite Mahlzeit bringt nichts Neues');
  assert.equal(second.body.data.updated, 2);
  assert.equal(second.body.data.skipped, 0);
  assert.deepEqual(openAmounts(list), ['4 el', '4'], 'beide Mengen stehen zusammen auf der Liste');
  assert.deepEqual(second.body.data.added_ids, []);
  assert.deepEqual(openNames(list), [' öl ', 'Zwiebeln'], 'keine Dublette auf der Liste');
  assert.equal(
    db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ? AND on_shopping_list = 1').get(b.id).c, 2,
    'die uebersprungenen Zutaten gelten als auf der Liste - die Karte bietet keinen leeren Transfer mehr an',
  );
  assert.equal(second.body.data.ingredient_ids.length, 2, 'die Antwort nennt die markierten Zutaten');

  // Das Undo nimmt auch die nur markierten Zutaten zurueck.
  const undo = await call('POST', '/shopping/items/undo-transfer', {
    ids: second.body.data.added_ids, ingredient_ids: second.body.data.ingredient_ids, updated_items: second.body.data.updated_items,
  });
  assert.equal(undo.status, 200);
  assert.deepEqual(undo.body.data, { removed: 0, restored: 2 });
  assert.deepEqual(openAmounts(list), ['2 EL', '2'], 'das Undo nimmt nur die Mengen der zweiten Mahlzeit zurueck');
  assert.equal(
    db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ? AND on_shopping_list = 0').get(b.id).c, 2,
    'nach dem Undo sind die Zutaten der zweiten Mahlzeit wieder offen',
  );
  assert.deepEqual(openNames(list), [' öl ', 'Zwiebeln'], 'das Undo der zweiten Karte laesst die erste stehen');
});

test('D2 abgehakt zaehlt nicht: was gekauft ist, braucht das naechste Gericht wieder', async () => {
  const list = d2List('D2-Abgehakt');
  db.prepare('INSERT INTO shopping_items (list_id, name, is_checked) VALUES (?, ?, 1)').run(list, 'Zwiebeln');
  const m = (await createMeal({ date: '2027-01-06', title: 'G3', recipe_id: D2_RECIPE })).body.data;
  const r = await call('POST', `/${m.id}/to-shopping-list`, { listId: list });
  assert.equal(r.body.data.transferred, 2);
  assert.equal(r.body.data.skipped, 0);
});

test('D2 Wochenimport: materialisiert Rezept-Mahlzeiten, eine Zeile je Name', async () => {
  const list = d2List('D2-Woche');
  await createMeal({ date: '2027-02-01', title: 'W-Rezept', recipe_id: D2_RECIPE });
  await createMeal({ date: '2027-02-02', title: 'W-Eigen', ingredients: [{ name: 'zwiebeln', quantity: '1 Stück' }, { name: 'Brot' }] });

  const r = await call('POST', '/week-to-shopping-list', { listId: list, week: '2027-02-01' });
  assert.equal(r.status, 200);
  assert.deepEqual(openNames(list), ['Zwiebeln', 'Öl', 'Brot'], 'Rezeptzutaten dabei, Zwiebeln einmal');
  const zwiebeln = db.prepare("SELECT quantity FROM shopping_items WHERE list_id = ? AND name = 'Zwiebeln'").get(list);
  assert.equal(zwiebeln.quantity, '2 + 1 Stück', 'zwei Mengen eines Namens, die sich nicht addieren lassen, stehen zusammen');
  assert.equal(r.body.data.transferred, 3);

  const again = await call('POST', '/week-to-shopping-list', { listId: list, week: '2027-02-01' });
  assert.equal(again.body.data.transferred, 0, 'zweiter Import: alles markiert');
});

test('D2 "Aus dem Essensplan": Vorschau zaehlt Rezept-Mahlzeiten ohne zu schreiben, Import mit Undo', async () => {
  const list = d2List('D2-Liste');
  db.prepare('INSERT INTO shopping_items (list_id, name) VALUES (?, ?)').run(list, 'ÖL');
  const m = (await createMeal({ date: '2027-03-01', title: 'L-Rezept', recipe_id: D2_RECIPE })).body.data;
  await createMeal({ date: '2027-03-02', title: 'L-Eigen', ingredients: [{ name: 'Milch', quantity: '1 l' }] });

  const preview = await call('POST', `/shopping/${list}/import-meal-plan`, { from: '2027-03-01', to: '2027-03-07', preview: true });
  assert.equal(preview.status, 200);
  const { items, ...counts } = preview.body.data;
  assert.deepEqual(counts, { transferred: 3, added: 2, updated: 1, skipped: 0, meals: 2, preview: true });
  assert.deepEqual(items.map((/** @type {{ outcome: string }} */ item) => item.outcome).sort(), ['added', 'added', 'updated']);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ?').get(m.id).c, 0,
    'die Vorschau kopiert keine Rezeptzutaten');

  const before = openNames(list);
  const r = await call('POST', `/shopping/${list}/import-meal-plan`, { from: '2027-03-01', to: '2027-03-07' });
  assert.equal(r.body.data.added, 2);
  assert.equal(r.body.data.updated, 1);
  assert.equal(r.body.data.skipped, 0);
  assert.equal(r.body.data.added_ids.length, 2, 'der Import liefert IDs fuer das Rueckgaengig');
  assert.deepEqual(openNames(list), ['ÖL', 'Zwiebeln', 'Milch']);

  const undo = await call('POST', '/shopping/items/undo-transfer', {
    ids: r.body.data.added_ids, ingredient_ids: r.body.data.ingredient_ids, updated_items: r.body.data.updated_items,
  });
  assert.equal(undo.body.data.removed, 2);
  assert.deepEqual(openAmounts(list), [null], 'das Öl hat wieder keine Menge');
  assert.deepEqual(openNames(list), before, 'das Undo stellt die Liste wieder her');
  assert.equal(
    db.prepare(`SELECT COUNT(*) c FROM meal_ingredients mi JOIN meals ml ON ml.id = mi.meal_id
      WHERE ml.date BETWEEN '2027-03-01' AND '2027-03-07' AND mi.on_shopping_list = 1`).get().c, 0,
    'und alle Zutaten des Zeitraums sind wieder offen - auch die uebersprungene',
  );
  const again = await call('POST', `/shopping/${list}/import-meal-plan`, { from: '2027-03-01', to: '2027-03-07' });
  assert.equal(again.body.data.added, 2, 'derselbe Import geht nach dem Undo erneut');
});

test('#3792 part 2: meal and week transfers skip usual ingredients without marking them or materializing only-usual recipes', async () => {
  const list = d2List('D2-Usual-Liste');
  const mark = db.prepare("INSERT INTO shopping_usual_ingredients (ingredient_key, name) VALUES ('öl', 'Öl')").run().lastInsertRowid;
  try {
    const onlyOilRecipe = db.prepare("INSERT INTO recipes (title, created_by) VALUES ('Nur Öl', ?)").run(U).lastInsertRowid;
    db.prepare("INSERT INTO recipe_ingredients (recipe_id, name, quantity, category) VALUES (?, 'ÖL', '1 EL', 'Sonstiges')").run(onlyOilRecipe);
    const onlyOilMeal = (await createMeal({ date: '2027-04-05', title: 'Nur Öl', recipe_id: onlyOilRecipe })).body.data;
    const mixedMeal = (await createMeal({ date: '2027-04-06', title: 'Salat', ingredients: [{ name: 'Salat', quantity: '1' }, { name: 'öl', quantity: '2 EL' }] })).body.data;

    const single = await call('POST', `/${onlyOilMeal.id}/to-shopping-list`, { listId: list });
    assert.equal(single.status, 200);
    assert.equal(single.body.data.transferred, 0);
    assert.equal(single.body.data.usual_skipped, 1);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM meal_ingredients WHERE meal_id = ?').get(onlyOilMeal.id).c, 0);

    const week = await call('POST', '/week-to-shopping-list', { listId: list, week: '2027-04-05' });
    assert.equal(week.status, 200);
    assert.equal(week.body.data.transferred, 1);
    assert.equal(week.body.data.usual_skipped, 1, 'one name in two meals counts once, like the added ones');
    assert.deepEqual(openNames(list), ['Salat']);
    assert.deepEqual(db.prepare('SELECT name FROM meal_ingredients WHERE meal_id = ? AND on_shopping_list = 0').pluck().all(mixedMeal.id), ['öl']);
  } finally {
    db.prepare('DELETE FROM shopping_usual_ingredients WHERE id = ?').run(mark);
  }
});

test('#4102: a meal of a series does not move onto a day its series fills; the answer says why', async () => {
  const first = (await createMeal({ date: '2027-05-01', title: 'Pizza', repeat_weekly: true })).body.data;
  const series = first.recurrence_template_id;
  assert.ok(series, 'precondition: a weekly meal');
  const days = () => db.prepare('SELECT date FROM meals WHERE recurrence_template_id = ? ORDER BY date').pluck().all(series);
  const skipped = () => db.prepare('SELECT date FROM meal_recurrence_exceptions WHERE template_id = ? ORDER BY date').pluck().all(series);
  const refused = async (/** @type {string} */ what) => {
    const res = await call('PUT', `/${first.id}`, { date: '2027-05-08' });
    assert.deepEqual([res.status, res.body.reason], [409, 'meals_series_day_taken'], what);
    assert.deepEqual(skipped(), [], `${what}: a refused move skips no day of the series`);
  };

  // Nobody has opened the next week: its meal has no row yet and would be swallowed.
  await refused('week not opened');
  assert.deepEqual(days(), ['2027-05-01']);
  await call('GET', '/?week=2027-05-08');
  assert.deepEqual(days(), ['2027-05-01', '2027-05-08'], 'precondition: the next meal exists');
  await refused('week opened');
  assert.deepEqual(days(), ['2027-05-01', '2027-05-08']);

  // Any other day is free, the own day stays saveable, and the way back too.
  assert.equal((await call('PUT', `/${first.id}`, { date: '2027-05-01', title: 'Pizza Funghi' })).status, 200);
  assert.equal((await call('PUT', `/${first.id}`, { date: '2027-05-09' })).status, 200);
  assert.equal((await call('PUT', `/${first.id}`, { date: '2027-05-01' })).status, 200);
  assert.deepEqual(days(), ['2027-05-01', '2027-05-08']);
  // A day of the series whose meal was removed is free again.
  const next = db.prepare("SELECT id FROM meals WHERE recurrence_template_id = ? AND date = '2027-05-08'").pluck().get(series);
  assert.equal((await call('DELETE', `/${next}`)).status, 204);
  assert.equal((await call('PUT', `/${first.id}`, { date: '2027-05-08' })).status, 200);
  assert.deepEqual(days(), ['2027-05-08']);
});
