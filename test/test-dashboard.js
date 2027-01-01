/**
 * Modul: Dashboard-API-Test
 * Zweck: Validiert die Dashboard-Aggregationsabfragen mit node:sqlite
 * Ausführen: node test-dashboard.js
 */

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret';

import { DatabaseSync } from 'node:sqlite';
import { register } from 'node:module';
import { mock } from 'node:test';
import * as nodeAssert from 'node:assert/strict';

// Keep the whole suite on one fixed instant so seeding and later "today" reads
// never straddle midnight UTC mid-run (#3733).
const SUITE_NOW = Date.now();
mock.timers.enable({ apis: ['Date'], now: SUITE_NOW });
import { openSchemaDb } from './helpers/schema-db.js';
import { addLocalDays, toLocalDateKey } from '../public/shared/date.ts';
import { eachRule } from './css-rules.js';
import { elementOf, px, select, sheet, token } from './css-cascade.js';
import { element, gestureSession, gestureStyle, overviewMarkup, overviewSession, withGlobals, withStage } from './overview-harness/index.js';
import { litDocument, markupOf, nodesMarkup } from './lit-markup.js';
import { readFileSync } from './read-source.js';
const DASH = sheet('dashboard.css'); // die Kaskade der Uebersicht; die breite Buehne der Sitzungsfaelle (drei Spalten im Raster):
const OVERVIEW_STAGE = { width: 1440, computed: () => ({ display: 'flex', gridTemplateColumns: '300px 300px 300px' }) };

// Dynamisch geladen, weil beide Module inzwischen server/db.js in ihren
// Import-Graphen ziehen: statische Imports laufen vor der DB_PATH-Zuweisung
// oben, sodass db.js eine echte yuvomi.db im Repo anlegen würde
// (`test:db-isolation` wacht darüber).
const { hydrateBirthday, syncBirthdayArtifacts } = await import('../server/services/birthdays.js');
const { getUpcomingEvents } = await import('../server/services/calendar-event-reader.js');
const { expandRecurringEvents } = await import('../server/services/calendar-events.js');

/** @typedef {import('../public/pages/dashboard/state.ts').OverviewMember} OverviewMember */
/** @typedef {import('../public/pages/dashboard/state.ts').OverviewEvent} OverviewEvent */
/** @typedef {import('../public/pages/dashboard/state.ts').OverviewTask} OverviewTask */
/** @typedef {import('../public/pages/dashboard/state.ts').OverviewMeal} OverviewMeal */
/** @typedef {import('../public/pages/dashboard/state.ts').OverviewData} OverviewData */
/** @typedef {import('../public/pages/dashboard/wall/program.ts').WallData} WallData */
/** @typedef {import('../public/pages/dashboard/widgets.ts').DashboardUser} DashboardUser */
/** @typedef {import('../public/pages/dashboard/widgets.ts').WidgetConfig} WidgetConfig */
/** @typedef {import('../public/pages/dashboard/weather.ts').WeatherData} WeatherData */
/** @typedef {import('../public/pages/dashboard/weather.ts').WeatherDay} WeatherDay */
/** @typedef {import('../public/pages/dashboard/tiles/notes.ts').Note} Note */
/** @typedef {import('../public/pages/dashboard/tiles/meals.ts').MealEntry} MealEntry */
/** @typedef {import('../public/pages/dashboard/tiles/tasks.ts').Task} Task */
/** @typedef {import('../public/pages/dashboard/session/types.ts').SessionUser} SessionUser */

register('./test-browser-loader.mjs', import.meta.url);
// Der Anpassen-Modus (session/customize.ts) oeffnet den Optionen-Dialog und laedt
// SortableJS; beides braucht einen Browser. Nur fuer diesen einen Importeur steht
// davor eine Weiche: ohne gesetzten Stub (`__openWidgetOptionsStub`,
// `__makeSortableStub`) ruft sie das Echte. Vor dem ersten Fall registriert -
// die Faelle laufen an jedem `await` oben in der Datei schon los.
register(`data:text/javascript,${encodeURIComponent(`
  const options = ${JSON.stringify(new URL('../public/pages/dashboard/dialogs/widget-options.ts', import.meta.url).href)};
  export async function resolve(spec, ctx, next) {
    if (!ctx.parentURL?.endsWith('/pages/dashboard/session/customize.ts')) return next(spec, ctx);
    if (spec === '../dialogs/widget-options.ts') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('import * as real from ' + JSON.stringify(options) + '; export const openWidgetOptions = (...a) => (globalThis.__openWidgetOptionsStub ?? real.openWidgetOptions)(...a);') };
    if (spec === '/utils/sortable.ts') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export const makeSortable = async (...a) => (globalThis.__makeSortableStub ?? (await import("/utils/sortable.ts")).makeSortable)(...a);') };
    return next(spec, ctx);
  }`)}`);

let passed = 0;
let failed = 0;
/** @type {Promise<void>[]} */
const pendingTests = [];

function test(name, fn) {
  pendingTests.push(Promise.resolve()
    .then(fn)
    .then(() => {
      console.log(`  ✓ ${name}`);
      passed++;
    })
    .catch((err) => {
      console.error(`  ✗ ${name}: ${err.message}`);
      failed++;
    }));
}

function assert(condition, msg) {
  if (!condition) throw new Error(msg || 'Assertion fehlgeschlagen');
}


// --------------------------------------------------------
// DB aufbauen
// --------------------------------------------------------
// Volles Schema aus der Baseline (test/helpers/schema-db.js); sync_config traegt die Haushaltszone (siehe unten).
const db = openSchemaDb();

// Testdaten einfügen
const u1 = db.prepare(`INSERT INTO users (username, display_name, password_hash, avatar_color, role)
  VALUES ('admin', 'Anna Admin', 'x', '#007AFF', 'admin')`).run();
const u2 = db.prepare(`INSERT INTO users (username, display_name, password_hash, avatar_color)
  VALUES ('max', 'Max Muster', 'x', '#34C759')`).run();

const uid1 = u1.lastInsertRowid;
const uid2 = u2.lastInsertRowid;

// Lokale Kalendertage, nicht UTC: die Route liest Mahlzeitendatum, due_date und
// Geburtstage als lokale Kalenderwerte. Seedete der Test dagegen den UTC-Tag,
// fielen beide oestlich von UTC in den fruehen Morgenstunden auseinander und die
// Suite war zwischen 00:00 und 02:00 CEST rot - in UTC (CI) dagegen immer gruen.
// `inOneHour` bleibt ein echter Instant und damit korrekt in UTC.
const today = toLocalDateKey();
const tomorrow = addLocalDays(today, 1);

// DIE HAUSHALTSZONE MUSS DIESELBE SEIN, AUS DER DIE SAAT IHREN TAG NIMMT.
// Serverseitig beantwortet `todayKey()` die Frage "welcher Tag ist heute" aus
// `sync_config.household_timezone`; fehlt der Eintrag, faellt es still auf die
// Zone des RECHNERS zurueck. Genau dieser stille Rueckfall hat hier zweimal
// zugeschlagen (siehe den Kommentar oben zu 00:00-02:00 CEST, und #1076). Er
// stimmte bisher nur zufaellig mit `toLocalDateKey()` ueberein - jetzt steht es
// da, und der Waechter darunter faellt, wenn es jemand auseinanderzieht.
db.prepare('INSERT INTO sync_config (key, value) VALUES (?, ?)')
  .run('household_timezone', Intl.DateTimeFormat().resolvedOptions().timeZone);
const currentMonth = today.slice(0, 7);
const inOneHour = new Date(Date.now() + 3600000).toISOString();
const in30h = toLocalDateKey(new Date(Date.now() + 30 * 3600000));
const in72h = toLocalDateKey(new Date(Date.now() + 72 * 3600000));

// Aufgaben
db.prepare(`INSERT INTO tasks (title, priority, status, due_date, created_by, assigned_to)
  VALUES ('Urgent Task', 'urgent', 'open', ?, ?, ?)`).run(today, uid1, uid2);
db.prepare(`INSERT INTO tasks (title, priority, status, due_date, created_by)
  VALUES ('High Task morgen', 'high', 'open', ?, ?)`).run(tomorrow, uid1);
db.prepare(`INSERT INTO tasks (title, priority, status, due_date, created_by)
  VALUES ('High Task in 3 Tagen', 'high', 'open', ?, ?)`).run(in72h, uid1);
db.prepare(`INSERT INTO tasks (title, priority, status, due_date, created_by)
  VALUES ('Done Task', 'urgent', 'done', ?, ?)`).run(today, uid1);

// Kalender-Events
const evMeeting = db.prepare(`INSERT INTO calendar_events (title, start_datetime, created_by, assigned_to, color)
  VALUES ('Morgen-Meeting', ?, ?, ?, '#007AFF')`).run(inOneHour, uid1, uid2);
db.prepare(`INSERT INTO calendar_events (title, start_datetime, created_by)
  VALUES ('Event in 3 Tagen', ?, ?)`).run(in72h + 'T10:00:00Z', uid1);

// Multi-Assignments für Morgen-Meeting (uid1 + uid2 sind zugewiesen)
db.prepare(`INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)`).run(evMeeting.lastInsertRowid, uid1);
db.prepare(`INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)`).run(evMeeting.lastInsertRowid, uid2);

// Mahlzeiten
db.prepare(`INSERT INTO meals (date, meal_type, title, created_by)
  VALUES (?, 'breakfast', 'Haferbrei', ?)`).run(today, uid1);
db.prepare(`INSERT INTO meals (date, meal_type, title, created_by)
  VALUES (?, 'dinner', 'Pasta', ?)`).run(today, uid1);
db.prepare(`INSERT INTO meals (date, meal_type, title, created_by)
  VALUES (?, 'lunch', 'Salat morgen', ?)`).run(tomorrow, uid1);

// Notizen
db.prepare(`INSERT INTO notes (content, title, pinned, color, created_by)
  VALUES ('Wichtige Info', 'Pinnwand-Notiz', 1, '#FFEB3B', ?)`).run(uid1);
db.prepare(`INSERT INTO notes (content, pinned, color, created_by)
  VALUES ('Nicht angepinnt', 0, '#E3F2FF', ?)`).run(uid1);

// Geburtstage
db.prepare(`INSERT INTO birthdays (name, birth_date, created_by)
  VALUES ('Heute Geburtstag', ?, ?)`).run(`2012-${today.slice(5)}`, uid1);
db.prepare(`INSERT INTO birthdays (name, birth_date, created_by)
  VALUES ('Morgen Geburtstag', ?, ?)`).run(`2010-${tomorrow.slice(5)}`, uid1);
db.prepare(`INSERT INTO birthdays (name, birth_date, created_by)
  VALUES ('Anderer Nutzer', ?, ?)`).run(`2011-${today.slice(5)}`, uid2);

// Budget
db.prepare(`INSERT INTO budget_entries (title, amount, category, subcategory, date, created_by)
  VALUES ('Salary', 3000, 'Erwerbseinkommen', '', ?, ?)`).run(`${currentMonth}-05`, uid1);
db.prepare(`INSERT INTO budget_entries (title, amount, category, subcategory, date, created_by)
  VALUES ('Rent', -1200, 'housing', 'rent_mortgage', ?, ?)`).run(`${currentMonth}-06`, uid1);
db.prepare(`INSERT INTO budget_entries (title, amount, category, subcategory, date, created_by)
  VALUES ('Groceries', -450, 'food', 'supermarket', ?, ?)`).run(`${currentMonth}-07`, uid1);

console.log('\n[Dashboard-Test] API-Abfragen\n');

test('Der Speed-Dial bietet nur an, was der Betrachter anlegen darf (#1208)', async () => {
  // Die Liste stand ungefiltert da: wer Notizen auf `none` hatte, bekam trotzdem
  // „Notiz anlegen" angeboten und lief in ein 403. Aufgefallen ist es am
  // Wandtablett, wo ALLE vier Eintraege ins Leere fuehren - dessen Module stehen
  // samt und sonders auf `read`.
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const { setPermissions, clearPermissions } = await import('../public/permissions.ts');

  setPermissions({ admin: false, modules: {}, widgets: {}, capabilities: {} });
  const voll = markupOf(__test.renderFab());
  assert(voll.includes('data-route="/tasks"'), 'ohne Einschraenkung stehen alle vier da');
  assert(voll.includes('data-route="/notes"'));

  // Ein eingeschraenktes Mitglied: Notizen weg, der Rest bleibt.
  setPermissions({ admin: false, modules: { notes: 'none' }, widgets: {}, capabilities: {} });
  const teilweise = markupOf(__test.renderFab());
  assert(!teilweise.includes('data-route="/notes"'), 'ein gesperrtes Modul wird nicht angeboten');
  assert(teilweise.includes('data-route="/tasks"'), 'die uebrigen bleiben');

  // Ein Wandtablett: alles nur lesend, also kein Knopf. Ein Speed-Dial, der
  // sich auf eine leere Liste oeffnet, waere die schlechtere Haelfte des
  // Fehlers, den der Filter behebt.
  setPermissions({
    admin: false,
    modules: { tasks: 'read', calendar: 'read', shopping: 'none', notes: 'none' },
    widgets: {}, capabilities: {},
  });
  assert(markupOf(__test.renderFab()) === '', 'nur Lesezugriff heisst kein Anlege-Knopf');

  clearPermissions();
});

test('Notes widget options stay unchanged when the category catalog cannot load', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const current = { categories: [7, 8] };

  const result = await __test.openWidgetOptions('notes', current, {
    loadNotes: async () => null,
  });

  assert(result === null, 'ein Katalogfehler muss den Dialog abbrechen statt den gespeicherten Filter zu leeren');
});

test('Today-Highlights priorisieren dringende Aufgaben und nächsten Termin', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const result = __test.buildTodayHighlights({
    tasks: [
      { id: 1, title: 'Low task', priority: 'low' },
      { id: 2, title: 'Pay bill', priority: 'urgent' },
    ],
    events: /** @type {OverviewEvent[]} */ ([{ id: 3, title: 'Dentist' }]),
    shopping: { items: [{ is_checked: false }, { is_checked: true }] },
    meals: /** @type {OverviewMeal[]} */ (/** @type {unknown} */ ({ dinner: { title: 'Soup' } })),
  });

  assert(result.urgentTask.title === 'Pay bill', 'Urgent Task sollte priorisiert werden');
  assert(result.nextEvent.title === 'Dentist', 'Nächster Termin sollte übernommen werden');
  assert(result.openShoppingCount === 1, 'Offene Einkaufsartikel sollten gezählt werden');
  assert(result.meal.title === 'Soup', 'Geplante Mahlzeit sollte übernommen werden');
});

test('Today-Highlights wählt die Mahlzeit passend zur Tageszeit', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const RealDate = Date;
  const withHour = (hour, fn) => {
    class FakeDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) { super('2026-07-03T00:00:00'); this.setHours(hour); return; }
        super(...args);
      }
    }
    globalThis.Date = FakeDate;
    try { return fn(); } finally { globalThis.Date = RealDate; }
  };
  const meals = /** @type {OverviewMeal[]} */ ([
    { meal_type: 'breakfast', title: 'Eier' },
    { meal_type: 'lunch', title: 'Salat' },
    { meal_type: 'dinner', title: 'Suppe' },
  ]);

  const morning = withHour(8, () => __test.buildTodayHighlights({ meals }));
  assert(morning.mealType === 'breakfast' && morning.meal.title === 'Eier', 'Morgens sollte Frühstück gezeigt werden');

  const noon = withHour(13, () => __test.buildTodayHighlights({ meals }));
  assert(noon.mealType === 'lunch' && noon.meal.title === 'Salat', 'Mittags sollte Mittagessen gezeigt werden');

  const evening = withHour(20, () => __test.buildTodayHighlights({ meals }));
  assert(evening.mealType === 'dinner' && evening.meal.title === 'Suppe', 'Abends sollte Abendessen gezeigt werden');

  // Frühstück nicht geplant → nächste geplante Mahlzeit des Tages
  const onlyDinner = withHour(8, () => __test.buildTodayHighlights({ meals: [{ meal_type: 'dinner', title: 'Suppe' }] }));
  assert(onlyDinner.meal.title === 'Suppe', 'Ohne Frühstück sollte die nächste geplante Mahlzeit gezeigt werden');
});

/* DER SNACK NIMMT AN DER AUSWAHL TEIL (#2206). Seit 2.79.0 traegt `todayMeals`
 * auch den Snack an die Wand, `selectTodayMeal()` lief aber nur Fruehstueck,
 * Mittag und Abend ab: ein Tag, dessen einzige offene Mahlzeit der Snack war,
 * zeigte keine Mahlzeit. Eingeordnet wird er an seiner nominalen Slot-Zeit
 * (MEAL_DEFAULT_TIMES, 15:30) zwischen Mittag und Abend.
 *
 * Zone und Uhr stehen still (Europe/Berlin, Juli = UTC+2), ohne `await`
 * zwischen Stellen und Zuruecksetzen - die Tests laufen verschraenkt. */
test('Today-Highlights: ein geplanter Snack erscheint (#2206)', async () => {
  const tz = await import('/shared/timezone.ts');
  const { __test } = await import('../public/pages/dashboard/index.ts');

  // Ab hier synchron.
  const RealDate = Date;
  let fixedMs = 0;
  class FrozenDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [fixedMs])); }
    static now() { return fixedMs; }
  }
  // Wanduhr Berlin: Stunde h am 03.07.2026 = (h - 2) Uhr UTC.
  const atBerlin = (hour, fn) => {
    fixedMs = RealDate.UTC(2026, 6, 3, hour - 2, 0);
    return fn();
  };
  const snack = /** @type {OverviewMeal} */ ({ id: 41, meal_type: 'snack', title: 'Apfelschnitze' });
  const lunch = /** @type {OverviewMeal} */ ({ id: 42, meal_type: 'lunch', title: 'Salat' });
  const dinner = /** @type {OverviewMeal} */ ({ id: 43, meal_type: 'dinner', title: 'Suppe' });

  try {
    globalThis.Date = FrozenDate;
    tz.setDisplayTimeZone('Europe/Berlin');
    nodeAssert.equal(atBerlin(13, () => tz.nowFields().hour), 13, 'die Uhr steht auf 13:00 Berlin');

    const onlySnack = atBerlin(13, () => __test.buildTodayHighlights({ todayMeals: [snack] }));
    nodeAssert.equal(onlySnack.meal?.id, 41, 'nur ein Snack geplant: er ist die Mahlzeit des Tages');
    nodeAssert.equal(onlySnack.mealType, 'snack');

    const snackBeforeDinner = atBerlin(13, () => __test.buildTodayHighlights({ todayMeals: [snack, dinner] }));
    nodeAssert.equal(snackBeforeDinner.meal?.id, 41, 'ohne Mittag kommt der Snack (15:30) vor dem Abendessen');

    const morning = atBerlin(8, () => __test.buildTodayHighlights({ todayMeals: [dinner, snack] }));
    nodeAssert.equal(morning.meal?.id, 41, 'morgens ohne Fruehstueck und Mittag: der Snack ist das Naechste');

    const lunchFirst = atBerlin(13, () => __test.buildTodayHighlights({ todayMeals: [snack, lunch] }));
    nodeAssert.equal(lunchFirst.meal?.id, 42, 'mittags mit Mittagessen bleibt es beim Mittagessen');

    const objectShape = atBerlin(13, () => __test.buildTodayHighlights({ meals: /** @type {OverviewMeal[]} */ (/** @type {unknown} */ ({ snack: { id: 41, title: 'Apfelschnitze' } })) }));
    nodeAssert.equal(objectShape.meal?.id, 41, 'auch die Objektform kennt den Snack');

    // Nach dem Abendessen-Schwellwert ist der Snack vorbei - wie das Fruehstueck.
    const evening = atBerlin(20, () => __test.buildTodayHighlights({ todayMeals: [snack] }));
    nodeAssert.equal(evening.meal, null, 'abends ist der Nachmittagssnack vorbei');

    // Die Zeile, die Uebersicht und Wand gemeinsam lesen.
    const program = atBerlin(13, () => __test.buildTodayProgram(
      { todayMeals: [snack], upcomingEvents: [], urgentTasks: [] },
      { includeTasks: false, includeCalendar: false, now: new FrozenDate() },
    ));
    const row = program.rows.find((r) => r.kind === 'meal');
    nodeAssert.equal(row?.objectId, 41, 'das Tagesprogramm traegt die Snack-Zeile');
    nodeAssert.equal(row.sortKey, '15:30', 'eingeordnet an der nominalen Snack-Zeit');
  } finally {
    globalThis.Date = RealDate;
    tz.setDisplayTimeZone(null);
  }
});

test('Today-Highlights filtert Termine auf den heutigen Tag', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const todayStr = toLocalDateKey(new Date());
  const tomorrowStr = addLocalDays(todayStr, 1);

  const result = __test.buildTodayHighlights({
    events: [
      { id: 1, title: 'Termin Morgen', start_datetime: `${tomorrowStr}T10:00:00` },
      { id: 2, title: 'Termin Heute', start_datetime: `${todayStr}T14:30:00` },
    ],
  });

  assert(result.eventCount === 1, `Erwartet 1 Termin für heute, erhalten ${result.eventCount}`);
  assert(result.nextEvent.title === 'Termin Heute', 'Erwartet "Termin Heute" als nächsten Termin');
});

test('Tagesprogramm: Termin, Aufgabe und Mahlzeit mischen sich chronologisch', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const todayStr = toLocalDateKey(new Date());

  const result = __test.buildTodayProgram(/** @type {OverviewData} */ ({
    upcomingEvents: [{ id: 11, title: 'Zahnarzt', start_datetime: `${todayStr}T14:00:00` }],
    urgentTasks: [{ id: 22, title: 'Zettel abgeben', due_date: todayStr, due_time: '09:30:00', status: 'open' }],
    // Nur dinner geplant: selectTodayMeal fällt zu jeder Tageszeit auf dinner
    // vor (deterministisch, kein withHour nötig).
    todayMeals: [{ id: 33, meal_type: 'dinner', title: 'Pasta' }],
  // Feste Uhr: seit #1449 verlaesst ein beendeter Termin das Programm, und
  // der um 14:00 waere am Nachmittag sonst schon vorbei.
  }), { now: todayAt(8) });

  const kinds = result.rows.map((r) => r.kind);
  nodeAssert.deepEqual(kinds, ['task', 'event', 'meal'], 'Aufgabe 09:30 → Termin 14:00 → Abendessen (nominal 18:30)');
  nodeAssert.deepEqual(result.rows.map((r) => r.objectId), [22, 11, 33], 'jede Zeile trägt ihre Objekt-ID (Deep-Link-Anker, Paket 2)');
  const sorted = [...result.rows.map((r) => r.sortKey)].sort();
  nodeAssert.deepEqual(result.rows.map((r) => r.sortKey), sorted, 'Sortierschlüssel sind aufsteigend');
  nodeAssert.equal(result.nextUpcoming, null, 'kein Termin über heute hinaus');
});

test('Tagesprogramm: Überfälliges zuerst, Ganztägiges vor zeitlosen Aufgaben', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const todayStr = toLocalDateKey(new Date());
  const yesterdayStr = addLocalDays(todayStr, -1);

  const result = __test.buildTodayProgram(/** @type {OverviewData} */ ({
    upcomingEvents: [{ id: 1, title: 'Ferienbeginn', start_datetime: todayStr, all_day: 1 }],
    urgentTasks: [
      { id: 2, title: 'Ohne Uhrzeit', due_date: todayStr, status: 'open' },
      { id: 3, title: 'Längst fällig', due_date: yesterdayStr, status: 'open' },
    ],
  }));

  nodeAssert.deepEqual(
    result.rows.map((r) => r.title),
    ['Längst fällig', 'Ferienbeginn', 'Ohne Uhrzeit'],
    'Reihenfolge: überfällig (00:00) → ganztägig (00:01) → heute ohne Uhrzeit (00:02)',
  );
  nodeAssert.equal(result.rows[0].overdue, true, 'überfällige Zeile ist markiert');
});

test('formatDueDate: „Morgen fällig" erfindet ohne due_time keine Uhrzeit', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const tomorrowStr = addLocalDays(toLocalDateKey(new Date()), 1);
  // Ohne due_time ist 23:59:59 nur die interne Sortier-Krücke - sie darf nie
  // als „Morgen fällig – 23:59" im UI landen.
  const noTime = __test.formatDueDate(tomorrowStr, null);
  nodeAssert.ok(!/\d{1,2}:\d{2}/.test(noTime.text), `keine erfundene Uhrzeit, erhalten: ${noTime.text}`);
  const withTime = __test.formatDueDate(tomorrowStr, '09:30:00');
  nodeAssert.match(withTime.text, /09:30/, 'eine echte Uhrzeit bleibt sichtbar');
});

/* Die Faelligkeit folgt der ANZEIGEZONE, nicht dem Browser (#829 Teil 3, Nachlese
 * aus #851).
 *
 * `due_date`/`due_time` sind zonenlose Wanduhrzeit. Hier stand ein Umweg ueber
 * `new Date(`${date}T${time}`)`, und der machte daraus einen Zeitpunkt der
 * BROWSER-Zone - den formatDate/formatTime anschliessend in die Anzeigezone
 * umrechneten. Mit Haushalt auf Honolulu und Browser in Berlin wurde aus einer
 * fuer 21:00 eingetragenen Aufgabe eine fuer 9:00, und dieselbe Uhr entschied
 * ueber "heute"/"morgen".
 *
 * Der Test setzt die Zone ueber DENSELBEN Spezifizierer, den dashboard.js
 * benutzt (`/shared/timezone.ts`) - ueber den Repo-Pfad importiert waere es eine
 * zweite Modulinstanz mit eigenem Zonen-Cache, und der Test liefe an seinem
 * eigenen Gegenstand vorbei. */
test('formatDueDate liest due_date/due_time in der Anzeigezone, nicht im Browser', async () => {
  const tz = await import('/shared/timezone.ts');
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = (f) => `${f.year}-${p2(f.month)}-${p2(f.day)}`;

  const ZONES = ['Pacific/Honolulu', 'Pacific/Kiritimati'];
  try {
    for (const zone of ZONES) {
      tz.setDisplayTimeZone(zone);
      const today = stamp(tz.nowFields());

      // Die eingetippte Uhrzeit bleibt die eingetippte Uhrzeit.
      //
      // Geprueft wird der STEMPEL, nicht die fertige Schreibweise: `/i18n.js` ist
      // in diesem Kontext ein Stub, der `String(d)` zurueckgibt und deshalb gar
      // nicht umrechnet - eine Assertion auf "steht 21:00 drin" waere hier gruen,
      // egal was uebergeben wird. Die Eigenschaft, an der es haengt, ist, dass
      // die zonenlose Wanduhrzeit als Stempel weitergereicht wird statt als Date
      // der Browser-Zone; nur die kann dieser Kontext sehen.
      const withTime = __test.formatDueDate(today, '21:00:00');
      nodeAssert.match(withTime.text, /\d{4}-\d{2}-\d{2}T21:00/,
        `${zone}: die Wanduhrzeit muss als Stempel an den Formatierer gehen, erhalten: ${withTime.text}`);
      nodeAssert.ok(!/GMT/.test(withTime.text),
        `${zone}: ein Date-Umweg wuerde die Zeit in der Browser-Zone einfrieren, erhalten: ${withTime.text}`);

      // Und "heute" ist der Tag der Anzeigezone, nicht der des Browsers.
      nodeAssert.match(withTime.text, /dashboard\.(dueToday|overdue)/,
        `${zone}: der heutige Tag der Anzeigezone muss als heute gelten, erhalten: ${withTime.text}`);

      const shiftDay = (key, days) => {
        const [y, m, d] = key.split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d) + days * 86400000).toISOString().slice(0, 10);
      };
      nodeAssert.match(__test.formatDueDate(shiftDay(today, 1), null).text, /dashboard\.dueTomorrow/,
        `${zone}: der Folgetag der Anzeigezone ist morgen`);

      // JEDER Ausgabepfad, der eine Uhrzeit zeigt - nicht nur der heutige. Der
      // ueberfaellige und der Bald-Zweig bauen ihre Beschriftung ueber eine eigene
      // Zeile (`fullLabel`), und die blieb bei einer ersten Fassung dieses Tests
      // ungeprueft: sie kommt bei "heute faellig" gar nicht vor.
      const paths = [
        [shiftDay(today, -1), '21:00:00', /dashboard\.overdue/, 'gestern 21:00 ist ueberfaellig'],
        [shiftDay(today, 1), '23:30:00', /dashboard\.(dueSoon|dueTomorrow)/, 'morgen spaet'],
        [shiftDay(today, 1), '09:30:00', /dashboard\.dueTomorrow/, 'morgen frueh'],
        [shiftDay(today, 4), '14:00:00', /\d/, 'in vier Tagen'],
      ];
      for (const [day, time, expect, what] of paths) {
        const res = __test.formatDueDate(day, time);
        nodeAssert.match(res.text, expect, `${zone}: ${what}, erhalten: ${res.text}`);
        nodeAssert.match(res.text, new RegExp(`${day}T${time.slice(0, 5)}`),
          `${zone}: ${what} - die Wanduhrzeit muss als Stempel weitergereicht werden, erhalten: ${res.text}`);
        nodeAssert.ok(!/GMT/.test(res.text),
          `${zone}: ${what} - ein Date-Umweg friert die Zeit in der Browser-Zone ein, erhalten: ${res.text}`);
      }
    }
  } finally {
    tz.setDisplayTimeZone(null);
  }
});

/* Die Grenze zwischen „gleich faellig" und „schon vorbei" - an JEDER Minute des
 * Tages, nicht an der, die gerade zufaellig ist.
 *
 * Diese Probe erbte ihre Eingabe von der echten Uhr: sie las `nowFields()`,
 * rechnete `Date.UTC(...) + 60000` und reichte nur STUNDE UND MINUTE des
 * Ergebnisses weiter, den Tag aber unveraendert aus dem Vorher. Um 23:59 der
 * Anzeigezone faellt die eine Minute auf den naechsten Tag: die Uhrzeit sprang
 * auf 00:00, der Tag blieb stehen, und die angebliche „Minute in der Zukunft"
 * war in Wahrheit 23 Stunden und 59 Minuten VERGANGENHEIT. `formatDueDate`
 * antwortete voellig richtig „ueberfaellig", der Test nannte das einen Fehler.
 *
 * Ein Tageswechsel ist nicht die Zeitzone des RECHNERS - der spielt hier keine
 * Rolle, weil `zonedFields()` mit gesetzter Anzeigezone ueber
 * `Intl.DateTimeFormat` liest und `Date.UTC`/`getUTC*` reine Feldarithmetik
 * sind. Gemessen: unter TZ=UTC, TZ=Europe/Berlin und TZ=America/Los_Angeles
 * faellt exakt dieselbe eine Minute (2026-09-09T09:59Z = 23:59 in Honolulu).
 * Die Suite war deshalb 1439 Minuten am Tag gruen und blind, und der eine rote
 * Lauf sah aus wie eine Zonenabhaengigkeit, weil er nur dem einen Rechner
 * begegnete, der gerade lief.
 *
 * Deshalb steht hier BEIDES still: die Anzeigezone (wie in den Proben darueber)
 * und die Uhr. Zwischen dem Stellen und dem Zuruecksetzen liegt kein `await` -
 * die Tests dieser Datei laufen verschraenkt, und ein `await` mitten drin
 * uebergaebe einer anderen Probe eine gestellte Uhr und eine fremde Zone.
 */
test('formatDueDate: die Faelligkeitsgrenze haelt an jeder Minute des Tages', async () => {
  const tz = await import('/shared/timezone.ts');
  const { __test } = await import('../public/pages/dashboard/index.ts');

  // Ab hier synchron.
  const RealDate = Date;
  let fixedMs = RealDate.UTC(2026, 8, 9);
  class FrozenDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [fixedMs])); }
    static now() { return fixedMs; }
  }

  const p2 = (n) => String(n).padStart(2, '0');
  const dayOf = (f) => `${f.year}-${p2(f.month)}-${p2(f.day)}`;
  // Wanduhr-Felder plus/minus Minuten - dieselbe Feldarithmetik, die
  // `formatDueDate` intern fuehrt, und diesmal MIT dem Tagesuebertrag.
  const shiftWallMinutes = (f, minutes) => {
    const d = new RealDate(RealDate.UTC(f.year, f.month - 1, f.day, f.hour, f.minute) + minutes * 60000);
    return {
      day: `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`,
      time: `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`,
    };
  };

  try {
    globalThis.Date = FrozenDate;
    // Eine westlich von UTC (-10), eine knapp oestlich (+2) und eine am
    // aeussersten Ostrand (+14): der Tageswechsel der Anzeigezone faellt in
    // jeder auf eine andere UTC-Minute, und in Kiritimati liegt er sogar auf
    // einem anderen UTC-Datum.
    for (const zone of ['Pacific/Honolulu', 'Europe/Berlin', 'Pacific/Kiritimati']) {
      tz.setDisplayTimeZone(zone);
      let sawLastMinuteOfDay = 0;

      // Ein voller Tag im Minutenraster - damit ist die 23:59 der Zone
      // zwangslaeufig dabei, in welcher Zone auch immer.
      for (let i = 0; i < 1440; i++) {
        fixedMs = RealDate.UTC(2026, 8, 9) + i * 60000;
        const now = tz.nowFields();
        const when = `${zone} @ ${dayOf(now)} ${p2(now.hour)}:${p2(now.minute)}`;
        if (now.hour === 23 && now.minute === 59) sawLastMinuteOfDay += 1;

        // Eine Minute spaeter ist noch nicht vorbei - auch wenn sie ueber
        // Mitternacht faellt.
        const future = shiftWallMinutes(now, 1);
        const ahead = __test.formatDueDate(future.day, future.time);
        nodeAssert.equal(ahead.overdue, false,
          `${when}: eine Minute spaeter (${future.day} ${future.time}) ist nicht ueberfaellig, erhalten: ${ahead.text}`);

        // Und eine Minute frueher ist es. Ohne diese Haelfte bestuende die Probe
        // auch dann, wenn `formatDueDate` gar nichts mehr ueberfaellig nennt.
        const past = shiftWallMinutes(now, -1);
        const behind = __test.formatDueDate(past.day, past.time);
        nodeAssert.equal(behind.overdue, true,
          `${when}: eine Minute frueher (${past.day} ${past.time}) ist ueberfaellig, erhalten: ${behind.text}`);

        // Die Grenze selbst: genau jetzt faellig ist noch nicht vorbei. Ohne
        // diesen Fall bliebe ein `<=` statt `<` in `formatDueDate` unbemerkt -
        // gemessen: die Probe war mit dieser Aenderung gruen.
        const same = shiftWallMinutes(now, 0);
        const onTime = __test.formatDueDate(same.day, same.time);
        nodeAssert.equal(onTime.overdue, false,
          `${when}: genau jetzt faellig (${same.day} ${same.time}) ist noch nicht ueberfaellig, erhalten: ${onTime.text}`);
      }

      // Sonst haette das Raster die Stelle, um die es geht, gar nicht getroffen.
      nodeAssert.equal(sawLastMinuteOfDay, 1,
        `${zone}: das Raster muss den Tageswechsel genau einmal enthalten, gezaehlt: ${sawLastMinuteOfDay}`);
    }
  } finally {
    globalThis.Date = RealDate;
    tz.setDisplayTimeZone(null);
  }
});

/* „Heute"/„Morgen" an einem echten ZEITPUNKT (#829, Nachlese #851).
 *
 * Hier stand `d.toDateString() === new Date().toDateString()` - beide Seiten in
 * der Browser-Zone. `d` ist an dieser Stelle oft ein synchronisierter Termin,
 * also ein Instant mit eigener Zone: ein Geraet in einer anderen Zone nannte
 * denselben Termin „Heute", waehrend er im Haushalt morgen liegt. Anders als bei
 * `formatDueDate` wird hier wirklich UMGERECHNET, denn ein Instant traegt seine
 * Zone selbst - das ist der Unterschied, den shared/timezone.ts fuehrt.
 *
 * Geprueft wird die EIGENSCHAFT ueber ein Raster, nicht ein konstruierter
 * Einzelfall: „das Label heisst genau dann heute, wenn der Tag des Zeitpunkts in
 * der Anzeigezone der heutige ist". Eine erste Fassung setzte einen einzelnen
 * Zeitpunkt und war gruen und blind - er fiel zufaellig in BEIDEN Zonen auf
 * heute, also unterschied er die Fassungen nicht. Ein Raster ueber zwei Tage
 * trifft die Abweichung zwangslaeufig, sobald die Zonen auseinanderliegen. */
test('relativeDateLabel benennt einen Zeitpunkt in der Anzeigezone', async () => {
  const tz = await import('/shared/timezone.ts');
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const shiftDay = (key, days) => {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d) + days * 86400000).toISOString().slice(0, 10);
  };

  try {
    for (const zone of ['Pacific/Honolulu', 'Pacific/Kiritimati']) {
      tz.setDisplayTimeZone(zone);
      const n = tz.nowFields();
      const p2 = (x) => String(x).padStart(2, '0');
      const today = `${n.year}-${p2(n.month)}-${p2(n.day)}`;

      let sawToday = 0;
      let sawTomorrow = 0;
      // Alle zwei Stunden ueber zwei Tage, ab jetzt.
      for (let h = 0; h < 48; h += 2) {
        const d = new Date(Date.now() + h * 3600000);
        const dayInZone = tz.zonedDateKey(d);
        const label = __test.relativeDateLabel(d);

        if (dayInZone === today) {
          nodeAssert.equal(label, 'common.today',
            `${zone}: +${h}h faellt in der Anzeigezone auf heute (${dayInZone}), heisst aber "${label}"`);
          sawToday += 1;
        } else if (dayInZone === shiftDay(today, 1)) {
          nodeAssert.equal(label, 'common.tomorrow',
            `${zone}: +${h}h faellt auf morgen (${dayInZone}), heisst aber "${label}"`);
          sawTomorrow += 1;
        } else {
          nodeAssert.ok(label !== 'common.today' && label !== 'common.tomorrow',
            `${zone}: +${h}h faellt auf ${dayInZone}, traegt aber "${label}"`);
        }
      }
      // Sonst haette das Raster nichts geprueft.
      nodeAssert.ok(sawToday > 0 && sawTomorrow > 0,
        `${zone}: das Raster traf weder heute noch morgen - es prueft nichts`);
    }
  } finally {
    tz.setDisplayTimeZone(null);
  }
});

/* Ein DATUMS-KEY wird gelesen, ein ZEITPUNKT umgerechnet - und ein Date, das aus
 * einem Key gebaut wurde, ist die gefaehrliche Mitte.
 *
 * Die erste Fassung dieses Fixes schickte alles durch `zonedDateKey()`. Fuer
 * einen echten Instant und fuer einen Key-STRING ist das richtig - `zonedFields`
 * liest zonenlose Strings, statt sie zu rechnen. Fuer
 * `parseLocalDateKey('2026-08-25')` aber, also Mitternacht der BROWSER-Zone, ist
 * es einen Tag daneben: damit war derselbe Fehler wieder da, gegen den dieser PR
 * angetreten ist, nur ueber einen anderen Weg.
 *
 * Die Pflicht liegt deshalb beim AUFRUFER, und genau dort setzt dieser Test an:
 * nicht an `relativeDateLabel` (das war nie kaputt, wenn man ihm einen String
 * gab), sondern an den Stellen, die vorher ein Date daraus bauten. Ein Test auf
 * die Funktion allein waere gruen und blind gewesen - gemessen, nicht vermutet. */
test('die Termin-Auswahl "heute" folgt der Anzeigezone, nicht dem Browser', async () => {
  const tz = await import('/shared/timezone.ts');
  const { __test } = await import('../public/pages/dashboard/index.ts');
  try {
    for (const zone of ['Pacific/Honolulu', 'Pacific/Kiritimati']) {
      tz.setDisplayTimeZone(zone);
      const n = tz.nowFields();
      const p2 = (x) => String(x).padStart(2, '0');
      const today = `${n.year}-${p2(n.month)}-${p2(n.day)}`;
      const shift = (days) => {
        const [y, m, d] = today.split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d) + days * 86400000).toISOString().slice(0, 10);
      };

      const res = __test.buildTodayHighlights({
        events: [
          { id: 1, title: 'Heute', start_datetime: `${today}T10:00` },
          { id: 2, title: 'Morgen', start_datetime: `${shift(1)}T10:00` },
          { id: 3, title: 'Gestern', start_datetime: `${shift(-1)}T10:00` },
        ],
      });
      nodeAssert.equal(res.nextEvent?.title, 'Heute',
        `${zone}: nur der Termin am heutigen Tag DER ANZEIGEZONE zaehlt, bekam: ${res.nextEvent?.title}`);
    }
  } finally {
    tz.setDisplayTimeZone(null);
  }
});

test('relativeDateLabel benennt einen Datums-Key ohne ihn umzurechnen', async () => {
  const tz = await import('/shared/timezone.ts');
  const { __test } = await import('../public/pages/dashboard/index.ts');
  try {
    for (const zone of ['Pacific/Honolulu', 'Pacific/Kiritimati']) {
      tz.setDisplayTimeZone(zone);
      const n = tz.nowFields();
      const p2 = (x) => String(x).padStart(2, '0');
      const today = `${n.year}-${p2(n.month)}-${p2(n.day)}`;
      const shift = (days) => {
        const [y, m, d] = today.split('-').map(Number);
        return new Date(Date.UTC(y, m - 1, d) + days * 86400000).toISOString().slice(0, 10);
      };
      nodeAssert.equal(__test.relativeDateLabel(today), 'common.today', zone);
      nodeAssert.equal(__test.relativeDateLabel(shift(1)), 'common.tomorrow', zone);
      nodeAssert.ok(!['common.today', 'common.tomorrow'].includes(__test.relativeDateLabel(shift(3))), zone);
      nodeAssert.equal(__test.relativeDateLabel(null), '', 'kein Wert, kein Label');
    }
  } finally {
    tz.setDisplayTimeZone(null);
  }
});

test('Tagesprogramm: Ausblick kennt die nächste fällige Aufgabe über heute hinaus', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const todayStr = toLocalDateKey(new Date());
  const tomorrowStr = addLocalDays(todayStr, 1);
  const result = __test.buildTodayProgram(/** @type {OverviewData} */ ({
    urgentTasks: [{ id: 5, title: 'Zettel abgeben', due_date: tomorrowStr, status: 'open' }],
  }));
  nodeAssert.equal(result.rows.length, 0, 'morgen Fälliges erzeugt keine Heute-Zeile');
  nodeAssert.equal(result.nextDueTask?.id, 5, 'die nächste Frist steht als Ausblick bereit');
});

test('Cockpit-Coda nennt die morgen fällige Aufgabe statt falscher Entwarnung', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const todayStr = toLocalDateKey(new Date());
  const tomorrowStr = addLocalDays(todayStr, 1);
  const prevWindow = global.window;
  global.window = { yuvomi: null };
  try {
    // Programm hat eine Heute-Zeile UND morgen ist etwas fällig → Coda-Variante.
    const withTomorrow = markupOf(__test.renderTodayCockpit(/** @type {OverviewData} */ ({
      upcomingEvents: [{ id: 1, title: 'Heute Abend', start_datetime: `${todayStr}T20:00:00` }],
      urgentTasks: [{ id: 5, title: 'Zettel abgeben', due_date: tomorrowStr, status: 'open' }],
    // Feste Uhr (#1449): nach 20 Uhr waere der Termin vorbei und die Zeile weg.
    }), [], false, { now: todayAt(9) }));
    nodeAssert.match(withTomorrow, /todayNothingElseTomorrow/, 'Coda warnt vor der Morgen-Frist');
    // Leerer Tag, nur die Morgen-Aufgabe → Zustandszeile trägt sie als Ausblick.
    const stateRow = markupOf(__test.renderTodayCockpit(/** @type {OverviewData} */ ({
      urgentTasks: [{ id: 5, title: 'Zettel abgeben', due_date: tomorrowStr, status: 'open' }],
    }), []));
    nodeAssert.match(stateRow, /todayFree/, 'leerer Tag zeigt die Zustandszeile');
    nodeAssert.match(stateRow, /todayNextUp/, 'der Ausblick nennt die Morgen-Aufgabe');
  } finally {
    global.window = prevWindow;
  }
});

test('"Heute frei"/"Fuer heute alles erledigt" entfaellt neben einer sichtbaren Schichtplan-Kachel (S-18)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const prevWindow = global.window;
  global.window = { yuvomi: null };
  try {
    // Ohne Schedule-Kachel (Vorgabe): der leere Tag darf "Heute frei" sagen.
    const withoutWidget = markupOf(__test.renderTodayCockpit({}, []));
    nodeAssert.match(withoutWidget, /todayFree/, 'ohne sichtbare Schichtplan-Kachel bleibt die alte Zustandszeile');
    // Mit sichtbarer Schedule-Kachel: dieselbe leere Aufgaben/Termin-Lage darf
    // NICHT mehr "Heute frei" behaupten - die Kachel daneben koennte etwas
    // ganz anderes zeigen (der urspruengliche Befund: eine echte Schicht).
    const withWidget = markupOf(__test.renderTodayCockpit({}, [{ id: 'schedule', visible: true }]));
    nodeAssert.ok(!/todayFree/.test(withWidget), 'eine sichtbare Schichtplan-Kachel darf nicht neben "Heute frei" widersprochen werden');
    // Dieselbe Regel fuer die "alles erledigt"-Variante (erledigte Aufgaben,
    // sonst nichts): auch sie ist neben der Kachel eine unvollstaendige Story.
    const allDoneWithWidget = markupOf(__test.renderTodayCockpit(
      /** @type {OverviewData} */ ({ urgentTasks: [{ id: 1, title: 'x', due_date: toLocalDateKey(new Date()), status: 'done' }] }),
      [{ id: 'schedule', visible: true }],
    ));
    nodeAssert.ok(!/todayAllDone/.test(allDoneWithWidget), '"alles erledigt" entfaellt ebenso neben einer sichtbaren Schichtplan-Kachel');
  } finally {
    global.window = prevWindow;
  }
});

// R24 (Critique G6 P2-2): ein neuer Haushalt ist nicht "frei", sondern leer.
// Solange die Erste-Schritte-Karte laeuft und nichts kommt, sagt die Zeile
// "Noch nichts geplant". Ein Ausblick (morgen faellig) oder ein Haushalt ohne
// laufende Karte behaelt "Heute frei". Setzen und Zuruecksetzen des Speichers
// stehen in EINEM synchronen Block: die Tests dieser Datei laufen verschraenkt.
test('R24: ein neuer Haushalt sagt "Noch nichts geplant" statt "Heute frei"', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const tomorrowStr = addLocalDays(toLocalDateKey(new Date()), 1);
  const store = new Map([['yuvomi-first-steps', JSON.stringify({ active: true, dismissed: false, done: {} })]]);
  const prevLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const prevWindow = global.window;
  let fresh, withOutlook, dismissed, noCard;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
  });
  global.window = { yuvomi: null };
  try {
    fresh = markupOf(__test.renderTodayCockpit({}, []));
    withOutlook = markupOf(__test.renderTodayCockpit(/** @type {OverviewData} */ ({ urgentTasks: [{ id: 5, title: 'Zettel abgeben', due_date: tomorrowStr, status: 'open' }] }), []));
    store.set('yuvomi-first-steps', JSON.stringify({ active: false, dismissed: true, done: {} }));
    dismissed = markupOf(__test.renderTodayCockpit({}, []));
    store.clear();
    noCard = markupOf(__test.renderTodayCockpit({}, []));
  } finally {
    if (prevLs) Object.defineProperty(globalThis, 'localStorage', prevLs);
    else delete globalThis.localStorage;
    global.window = prevWindow;
  }
  nodeAssert.match(fresh, /todayNothingPlanned/, 'der neue Haushalt sagt, dass noch nichts geplant ist');
  nodeAssert.match(fresh, /todayNothingPlannedSub/, 'und was hier erscheinen wird');
  nodeAssert.ok(!/todayFree/.test(fresh), 'kein "Heute frei" ueber einer leeren Uebersicht');
  nodeAssert.match(withOutlook, /todayFree/, 'kommt etwas, ist heute frei');
  nodeAssert.match(withOutlook, /todayNextUp/);
  nodeAssert.match(dismissed, /todayFree/, 'weggeklickte Karte: wie jeder Haushalt');
  nodeAssert.match(noCard, /todayFree/, 'ohne Karte: wie bisher');
});

// Review of #1099, finding 11: scheduleWidgetVisible read only widgetShown('schedule')
// (the layout config's `visible` flag), never isModuleDisabled('schedule') -
// unlike domainInCockpit() above it, which checks both. A household that
// disables the Schedule module can be left with a stale layout entry still
// carrying `visible: true` (nothing prunes it on disable), which would
// silently suppress "Heute frei"/"Fuer heute alles erledigt" forever, even
// though no Schedule tile is actually rendering anything anymore.
test('a disabled Schedule module cannot suppress "Heute frei" via a stale widget-layout entry (#1099 finding 11)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const prevWindow = global.window;
  try {
    // Modul aktiv + Kachel sichtbar (Ausgangslage von S-18 oben): weiterhin
    // unterdrueckt.
    global.window = /** @type {Window & typeof globalThis} */ (/** @type {unknown} */ ({ yuvomi: { isModuleDisabled: () => false } }));
    const enabledWithWidget = markupOf(__test.renderTodayCockpit({}, [{ id: 'schedule', visible: true }]));
    nodeAssert.ok(!/todayFree/.test(enabledWithWidget), 'bei aktivem Modul mit sichtbarer Kachel bleibt die Unterdrueckung');

    // Modul deaktiviert, Layout traegt aber noch die alte `visible: true`-Zeile:
    // die Kachel zeigt nichts mehr, "Heute frei" darf wieder erscheinen.
    global.window = /** @type {Window & typeof globalThis} */ (/** @type {unknown} */ ({ yuvomi: { isModuleDisabled: (m) => m === 'schedule' } }));
    const disabledWithStaleWidget = markupOf(__test.renderTodayCockpit({}, [{ id: 'schedule', visible: true }]));
    nodeAssert.match(disabledWithStaleWidget, /todayFree/, 'ein abgeschaltetes Modul darf "Heute frei" nicht ueber eine stehengebliebene Layout-Zeile unterdruecken');
  } finally {
    global.window = prevWindow;
  }
});

/* DAS HEUTE-BLATT KENNT JEDE QUELLE, DIE ETWAS OFFEN HAT (Critique 23.09.2026,
 * P1). Gemessen an Linda: zwei offene Dosen um 08:00 und eine wartende
 * Freigabe lagen in derselben Antwort, und das Blatt schloss mit „Danach steht
 * heute nichts mehr an". Die Faelle unten laufen alle ueber das MODELL, das
 * Cockpit und Wand gemeinsam lesen - und mit fester Uhr: offen oder nicht
 * haengt an der Tageszeit (Dosis faellig, Tonne vor Mittag). */
function todayAt(hour, minute = 0) {
  const now = new Date();
  now.setHours(hour, minute, 0, 0);
  return now;
}

/**
 * @param {{ perms?: { admin?: boolean, modules?: Record<string, string>, widgets?: Record<string, string>, capabilities?: Record<string, string> }, disabled?: string[] } | undefined} options
 */
async function withSheetEnv({ perms = { admin: true }, disabled = [] } = {}, fn) {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
  const prevWindow = global.window;
  global.window = /** @type {Window & typeof globalThis} */ (/** @type {unknown} */ ({ yuvomi: { isModuleDisabled: (m) => disabled.includes(m) } }));
  setPermissions({ admin: false, modules: {}, widgets: {}, capabilities: {}, ...perms });
  try {
    return fn(__test);
  } finally {
    clearPermissions();
    global.window = prevWindow;
  }
}

const sheetKinds = (model) => model.rows.map((row) => row.kind);
const eveningEvent = () => ({ id: 1, title: 'Elternabend', start_datetime: `${toLocalDateKey(new Date())}T20:00:00` });
const openDoses = () => ({ hasMeds: true, dosesTotal: 2, dosesTaken: 0, dosesSkipped: 0, nextDose: { name: 'Eisen', time: '08:00' } });

test('Heute-Blatt: eine offene Dosis steht im Blatt und haelt die Coda auf', () => withSheetEnv({}, (__test) => {
  const model = __test.buildTodayCockpitModel(
    { upcomingEvents: [eveningEvent()], health: openDoses() }, [], { now: todayAt(9) },
  );
  nodeAssert.ok(sheetKinds(model).includes('dose'), `die Dosis ist eine Zeile, erhalten: ${sheetKinds(model)}`);
  nodeAssert.equal(model.coda, null, 'keine Entwarnung, solange eine Dosis offen ist');

  const taken = __test.buildTodayCockpitModel(
    { upcomingEvents: [eveningEvent()], health: { ...openDoses(), dosesTaken: 2, nextDose: null } }, [], { now: todayAt(9) },
  );
  nodeAssert.ok(!sheetKinds(taken).includes('dose'), 'genommene Dosen sind keine offene Zeile');
  nodeAssert.match(String(taken.coda), /todayNothingElse/, 'sind alle genommen, faellt die Coda wieder');
}));

test('Heute-Blatt: die wartende Freigabe spricht nur zu Admins', async () => {
  const data = { upcomingEvents: [eveningEvent()], rewards: { view: 'approver', standings: [], participantCount: 0, pending: 2 } };
  await withSheetEnv({ perms: { admin: true } }, (__test) => {
    const model = __test.buildTodayCockpitModel(data, [], { now: todayAt(9) });
    nodeAssert.ok(sheetKinds(model).includes('approval'), 'der Admin sieht die Freigabe');
    nodeAssert.equal(model.coda, null, 'und keine Entwarnung daneben');
  });
  // Das Kind bekommt vom Server die Sicht `self`; `pending` zaehlt dort seine
  // eigenen Bitten (siehe den Test "(a2 x a8)" darunter).
  const kid = { ...data, rewards: { view: 'self', me: 7, standings: [], participantCount: 0, pending: 1 } };
  await withSheetEnv({ perms: { admin: false } }, (__test) => {
    const model = __test.buildTodayCockpitModel(kid, [], { now: todayAt(9) });
    nodeAssert.ok(!sheetKinds(model).includes('approval'), 'ein Kind entscheidet keine Freigaben');
    nodeAssert.match(String(model.coda), /todayNothingElse/, 'fuer das Kind ist der Tag ohne sie vollstaendig');
  });
});

/* DIE SICHT KOMMT VOM SERVER (Integration 2026-09-23, a2 x a8). Seit der
 * Belohnungs-Umbau liefert /dashboard `rewards.pending` je Sicht: `approver`
 * zaehlt alle offenen Anfragen, `self` nur die EIGENEN des Kindes. Die
 * Blatt-Quelle fragte nur das Client-Recht `isAdmin` - wer die Anfrage-Zahl
 * eines Kindes mit gesetztem Admin-Flag (veralteter Rechte-Stand, anderes
 * Konto im selben Speicher) bekam, las die eigene Bitte als "Freigabe". Die
 * Antwort traegt die Entscheidung schon; das Blatt folgt ihr. */
test('Heute-Blatt: Freigaben sprechen nur in der Sicht "approver" (a2 x a8)', async () => {
  const self = { upcomingEvents: [eveningEvent()], rewards: { view: 'self', me: 7, standings: [], pending: 1 } };
  await withSheetEnv({ perms: { admin: true } }, (__test) => {
    const model = __test.buildTodayCockpitModel(self, [], { now: todayAt(9) });
    nodeAssert.ok(!sheetKinds(model).includes('approval'),
      `die eigene Anfrage eines Kindes ist keine Freigabe, erhalten: ${sheetKinds(model)}`);
  });
  const family = { upcomingEvents: [eveningEvent()], rewards: { view: 'family', standings: [], pending: 0 } };
  await withSheetEnv({ perms: { admin: true } }, (__test) => {
    const model = __test.buildTodayCockpitModel(family, [], { now: todayAt(9) });
    nodeAssert.ok(!sheetKinds(model).includes('approval'), 'die Familien-Sicht kennt keine Freigaben');
  });
});

/* DIE ZAHL OFFENER FREIGABEN STEHT GENAU EINMAL: Belohnungen-Widget vor
 * Heute-Blatt vor Eltern-Kennzahlkachel. Widget sichtbar -> Blatt und Kachel
 * schweigen (Kein-Echo, `shown`); Widget aus, Blatt da -> nur das Blatt; Blatt
 * ausgeblendet -> die Kachel. Geprueft am AUFRUFER (`renderDashboardLayout`),
 * weil die Kachel nur dort erfaehrt, ob das Blatt die Zahl schon traegt. */
test('Freigaben: die Zahl steht an genau einer Stelle - Widget > Heute-Blatt > Kennzahlkachel', async () => {
  const data = {
    upcomingEvents: [eveningEvent()],
    // Notiz und Geburtstag halten die Reihe bei mindestens zwei Kacheln (der
    // Saldo steht seit R21 nicht mehr in ihr).
    pinnedNotes: [{ title: 'Zettel', pinned: 1 }], pinnedNotesCount: 1,
    birthdays: [{ name: 'Oma', days_until: 5, kind: 'birthday' }],
    rewards: { view: 'approver', me: 1, standings: [], participantCount: 2, pending: 2, catalog: [] },
  };
  const metricsOnly = [{ id: 'metrics', visible: true, size: '2x1' }];
  const pendingTile = (html) => /metric-card[^]*?rewardsPending/.test(html);
  await withSheetEnv({ perms: { admin: true } }, (__test) => {
    const sheet = __test.buildTodayCockpitModel(data, metricsOnly, { now: todayAt(9) });
    nodeAssert.ok(sheetKinds(sheet).includes('approval'), 'ohne Belohnungen-Widget traegt das Blatt die Freigabe');
    const withSheet = markupOf(__test.renderDashboardLayout(metricsOnly, data, null, 'EUR', { glanceHidden: false }));
    nodeAssert.ok(!pendingTile(withSheet), 'neben dem Blatt nennt die Kennzahlkachel die Freigaben nicht noch einmal');
    const withoutSheet = markupOf(__test.renderDashboardLayout(metricsOnly, data, null, 'EUR', { glanceHidden: true }));
    nodeAssert.ok(pendingTile(withoutSheet), 'ist das Blatt ausgeblendet, traegt die Kachel die Zahl');
    const withWidget = [...metricsOnly, { id: 'rewards', visible: true, size: '1x2' }];
    const sheetBesideWidget = __test.buildTodayCockpitModel(data, withWidget, { now: todayAt(9) });
    nodeAssert.ok(!sheetKinds(sheetBesideWidget).includes('approval'), 'neben dem Widget schweigt das Blatt');
    const layout = markupOf(__test.renderDashboardLayout(withWidget, data, null, 'EUR', { glanceHidden: false }));
    nodeAssert.ok(!pendingTile(layout.replace(/<div class="widget widget--rewards[^]*$/, '')),
      'neben dem Widget schweigt die Kachel');
  });
});

/* Dieselbe Regel fuer die Dosen (Browser-Abnahme der Integration: „2 Dosen
 * offen" im Blatt, „2 offen" in der Gesundheits-Kachel darunter). Die Kachel
 * tritt zurueck, solange das Blatt die offenen Dosen nennt - ausser eine
 * Packung muss nachbestellt werden: das sagt das Blatt nicht. */
test('Dosen: die Zahl offener Dosen steht nicht in Blatt UND Kennzahlkachel', async () => {
  const data = {
    pinnedNotes: [{ title: 'Zettel', pinned: 1 }], pinnedNotesCount: 1,
    birthdays: [{ name: 'Oma', days_until: 5, kind: 'birthday' }],
    health: { ...openDoses(), lowStockCount: 0 },
  };
  const metricsOnly = [{ id: 'metrics', visible: true, size: '2x1' }];
  const healthTile = (html) => /metric-card[^]*?metricDoses/.test(html);
  await withSheetEnv({ perms: { admin: true } }, (__test) => {
    nodeAssert.ok(sheetKinds(__test.buildTodayCockpitModel(data, metricsOnly, { now: todayAt(7) })).includes('dose'),
      'Vorbedingung: das Blatt nennt die Dosen');
    nodeAssert.ok(!healthTile(markupOf(__test.renderDashboardLayout(metricsOnly, data, null, 'EUR', { glanceHidden: false }))),
      'neben dem Blatt keine zweite Dosen-Zahl');
    nodeAssert.ok(healthTile(markupOf(__test.renderDashboardLayout(metricsOnly, data, null, 'EUR', { glanceHidden: true }))),
      'ohne Blatt traegt die Kachel sie');
    const refill = { ...data, health: { ...data.health, lowStockCount: 1 } };
    nodeAssert.match(markupOf(__test.renderDashboardLayout(metricsOnly, refill, null, 'EUR', { glanceHidden: false })), /healthRefill/,
      'eine Nachbestellung sagt das Blatt nicht - die Kachel bleibt');
  });
});

test('Heute-Blatt: die Tonne von heute und die von morgen (heute Abend rausstellen)', () => withSheetEnv({}, (__test) => {
  const today = toLocalDateKey(new Date());
  const tomorrow = addLocalDays(today, 1);
  const morning = __test.buildTodayCockpitModel({
    upcomingEvents: [eveningEvent()],
    wastePickups: [
      { date_key: today, type_name: 'Restmuell', deep_link: '?type=1' },
      { date_key: today, type_name: 'Papier', deep_link: '?type=2' },
    ],
  }, [], { now: todayAt(7) });
  const wasteRows = morning.rows.filter((row) => row.kind === 'waste');
  nodeAssert.equal(wasteRows.length, 1, 'zwei Tonnen eines Tages sind eine Zeile');
  nodeAssert.match(wasteRows[0].title, /Restmuell.*Papier/);
  nodeAssert.equal(morning.coda, null, 'am Morgen muss die Tonne noch raus - keine Entwarnung');

  const afternoon = __test.buildTodayCockpitModel({
    upcomingEvents: [eveningEvent()],
    wastePickups: [{ date_key: today, type_name: 'Restmuell' }],
  }, [], { now: todayAt(15) });
  nodeAssert.ok(sheetKinds(afternoon).includes('waste'), 'am Nachmittag bleibt die Auskunft stehen');
  nodeAssert.match(String(afternoon.coda), /todayNothingElse/, 'die abgeholte Tonne haelt die Coda nicht auf');

  const eve = __test.buildTodayCockpitModel({ wastePickups: [{ date_key: tomorrow, type_name: 'Bio' }] }, [], { now: todayAt(9) });
  const tonight = eve.rows.find((row) => row.kind === 'waste');
  nodeAssert.match(String(tonight?.sub), /todayWasteTonight/, 'die Abholung von morgen heisst: heute Abend rausstellen');
  nodeAssert.equal(eve.coda, null);
  nodeAssert.equal(eve.state, null, 'ein Tag mit offener Tonne ist nicht „heute frei"');
}));

test('Heute-Blatt: die Coda faellt, wenn alles Offene erledigt ist', () => withSheetEnv({}, (__test) => {
  const model = __test.buildTodayCockpitModel({
    upcomingEvents: [eveningEvent()],
    health: { ...openDoses(), dosesTaken: 1, dosesSkipped: 1, nextDose: null },
    rewards: { pending: 0 },
    wastePickups: [],
    housekeeping: { present: true, presentSince: `${toLocalDateKey(new Date())}T08:30:00`, workerName: 'Maria' },
  }, [], { now: todayAt(9) });
  nodeAssert.deepEqual(sheetKinds(model).sort(), ['event', 'housekeeping'], 'Termin und Auskunft, nichts Offenes');
  nodeAssert.match(String(model.coda), /todayNothingElse/, 'nichts mehr offen - jetzt stimmt die Entwarnung');
}));

/* Gefunden in der Browser-Verifikation: der Check-in der Haushaltshilfe ist ein
 * Instant ('...Z'), und die Zeile las ihren Platz im Tag per Regex aus dem
 * String - also in UTC, waehrend die Beschriftung daneben die Haushaltszone
 * zeigte. „seit 08:30" stand deshalb HINTER einer Dosis um 08:00 nicht,
 * sondern davor. Die Zone ist hier fest auf Honolulu gestellt, damit der Fall
 * auch in einer CI in UTC rot werden kann. */
test('Heute-Blatt: die Haushaltshilfe sortiert nach der Haushaltsuhr, nicht nach UTC', async () => {
  const tz = await import('/shared/timezone.ts');
  await withSheetEnv({}, (__test) => {
    tz.setDisplayTimeZone('Pacific/Honolulu');
    try {
      const now = new Date();
      const today = tz.zonedDateKey(now);
      const model = __test.buildTodayCockpitModel({
        housekeeping: { present: true, presentSince: `${today}T18:30:00Z`, workerName: 'Maria' },
      }, [], { now });
      const row = model.rows.find((r) => r.kind === 'housekeeping');
      nodeAssert.equal(row?.sortKey, tz.zonedTimeKey(`${today}T18:30:00Z`), 'der Platz im Tag ist die Wanduhr des Haushalts');
      nodeAssert.equal(row.sortKey, '08:30');
    } finally {
      tz.setDisplayTimeZone(null);
    }
  });
});

test('Heute-Blatt: Kein-Echo gilt auch fuer die neuen Quellen', () => withSheetEnv({}, (__test) => {
  const today = toLocalDateKey(new Date());
  const data = {
    health: openDoses(),
    rewards: { view: 'approver', pending: 1 },
    wastePickups: [{ date_key: today, type_name: 'Restmuell' }],
    myShiftsToday: [{ shift_type: { id: 3, name: 'Fruehdienst', start_time: '06:00', end_time: '14:00' } }],
    housekeeping: { present: true, presentSince: `${today}T08:30:00`, workerName: 'Maria' },
    birthdays: [{ id: 4, name: 'Oma Erna', days_until: 0, kind: 'birthday' }],
  };
  const all = __test.buildTodayCockpitModel(data, [], { now: todayAt(9) });
  nodeAssert.deepEqual(
    [...new Set(sheetKinds(all))].sort(),
    ['approval', 'birthday', 'dose', 'housekeeping', 'shift', 'waste'],
    'Vorbedingung: ohne Kacheln spricht jede Quelle',
  );
  for (const [widget, kind] of [['health', 'dose'], ['rewards', 'approval'], ['waste', 'waste'],
    ['schedule', 'shift'], ['housekeeping', 'housekeeping'], ['birthdays', 'birthday']]) {
    const model = __test.buildTodayCockpitModel(data, [{ id: widget, visible: true }], { now: todayAt(9) });
    nodeAssert.ok(!sheetKinds(model).includes(kind), `sichtbare ${widget}-Kachel: keine ${kind}-Zeile im Blatt`);
    nodeAssert.ok(sheetKinds(model).length > 0, 'die uebrigen Quellen sprechen weiter');
  }
}));

test('Heute-Blatt: ohne Gesundheitsrecht keine Dosen, abgeschaltetes Modul spricht nicht', async () => {
  const data = { upcomingEvents: [eveningEvent()], health: openDoses() };
  // Die Gegenprobe zuerst: ein Mitglied mit vollen Rechten sieht die Dosis.
  // Ohne sie waere jede Abwesenheit unten auch beim Nichtstun gruen.
  await withSheetEnv({ perms: { admin: false } }, (__test) => {
    const model = __test.buildTodayCockpitModel(data, [], { now: todayAt(9) });
    nodeAssert.ok(sheetKinds(model).includes('dose'), 'Vorbedingung: mit Recht steht die Dosis im Blatt');
  });
  await withSheetEnv({ perms: { admin: false, widgets: { health: 'none' } } }, (__test) => {
    const model = __test.buildTodayCockpitModel(data, [], { now: todayAt(9) });
    nodeAssert.ok(!sheetKinds(model).includes('dose'), 'ein gesperrtes Gesundheits-Widget heisst: keine Dosen im Blatt');
  });
  await withSheetEnv({ perms: { admin: false, modules: { health: 'none' } } }, (__test) => {
    const model = __test.buildTodayCockpitModel(data, [], { now: todayAt(9) });
    nodeAssert.ok(!sheetKinds(model).includes('dose'), 'ein gesperrtes Gesundheitsmodul ebenso');
  });
  await withSheetEnv({ disabled: ['health'] }, (__test) => {
    const model = __test.buildTodayCockpitModel(data, [], { now: todayAt(9) });
    nodeAssert.ok(!sheetKinds(model).includes('dose'), 'ein abgeschaltetes Modul spricht nicht');
  });
});

/* Review #1450: die Erinnerungs-Quelle hat keine eigene Kachel und lief deshalb
 * am Widget-Riegel von sourceSpeaks() vorbei. Ein gesperrtes Gesundheits-Widget
 * hielt die Dosen stumm, eine faellige Vorsorge-Erinnerung stand trotzdem
 * mit ihrem Titel im Blatt; ebenso Abo (budget), Aufgabe und Termin. */
test('Heute-Blatt: eine Erinnerung folgt dem Widget-Recht ihres Moduls', async () => {
  const reminders = [
    { id: 1, entity_type: 'health_prevention_due', entity_id: 7, entity_title: 'Darmkrebs-Vorsorge' },
    { id: 2, entity_type: 'subscription', entity_id: 8, entity_title: 'Streaming-Abo' },
    { id: 3, entity_type: 'task', entity_id: 9, entity_title: 'Steuer abgeben' },
    { id: 4, entity_type: 'event', entity_id: 10, entity_title: 'Zahnarzt' },
    { id: 5, entity_type: 'document_expiry', entity_id: 11, entity_title: 'Reisepass' },
  ];
  const titles = (model) => model.rows.filter((r) => r.kind === 'reminder').map((r) => r.title).sort();
  await withSheetEnv({ perms: { admin: false } }, (__test) => {
    const model = __test.buildTodayCockpitModel({ pendingReminders: reminders }, [], { now: todayAt(9) });
    nodeAssert.deepEqual(titles(model), ['Darmkrebs-Vorsorge', 'Reisepass', 'Steuer abgeben', 'Streaming-Abo', 'Zahnarzt'],
      'Vorbedingung: mit allen Rechten spricht jede Erinnerung');
  });
  await withSheetEnv({ perms: { admin: false, widgets: { health: 'none', budget: 'none', tasks: 'none', calendar: 'none' } } }, (__test) => {
    const model = __test.buildTodayCockpitModel({ pendingReminders: reminders }, [], { now: todayAt(9) });
    nodeAssert.deepEqual(titles(model), ['Reisepass'],
      'gesperrte Widgets heissen: keine Erinnerung aus ihrem Modul; ohne eigene Kachel (Dokumente) bleibt nur das Modulrecht');
  });
});

test('Heute-Blatt: unter dem Deckel bleibt, was offen ist', () => withSheetEnv({}, (__test) => {
  const today = toLocalDateKey(new Date());
  const events = Array.from({ length: 7 }, (_, i) => ({
    id: 100 + i, title: `Termin ${i}`, start_datetime: `${today}T${String(10 + i).padStart(2, '0')}:00:00`,
  }));
  const model = __test.buildTodayCockpitModel(
    { upcomingEvents: events, health: { ...openDoses(), nextDose: { name: 'Eisen', time: '23:00' } } },
    [], { now: todayAt(9) },
  );
  nodeAssert.ok(sheetKinds(model).includes('dose'), 'die offene Dosis spaet am Abend faellt nicht unter den Deckel');
  nodeAssert.equal(model.rows.length, __test.PROGRAM_ROW_CAP);
  nodeAssert.equal(model.overflow, 2);
  nodeAssert.equal(model.coda, null);
}));

test('Wand: dieselben Quellen, dieselbe Coda-Regel wie das Cockpit', () => withSheetEnv({}, (__test) => {
  const data = { upcomingEvents: [eveningEvent()], health: openDoses(), users: [] };
  const html = markupOf(__test.renderWallSurface(data, null, { now: todayAt(9) }));
  nodeAssert.match(html, /wall-row--health/, 'die Dosis steht auch an der Wand');
  nodeAssert.ok(!/todayNothingElse/.test(html), 'und die Wand gibt keine falsche Entwarnung');
  const done = markupOf(__test.renderWallSurface(
    { upcomingEvents: [eveningEvent()], health: { ...openDoses(), dosesTaken: 2, nextDose: null }, users: [] },
    null, { now: todayAt(9) },
  ));
  nodeAssert.match(done, /todayNothingElse/, 'alles genommen: die Wand schliesst mit der Coda');
}));

/* #1449: BEENDETE TERMINE TRETEN ZURUECK. Das Blatt verspricht, was heute NOCH
 * ansteht; ein Termin, dessen Ende hinter uns liegt, verlaesst es. Die
 * Termin-Kachel behaelt ihn, aber zurueckgetreten und oberhalb des Kommenden -
 * und ihr Fuenfer-Limit zaehlt nur das Kommende. */
test('Heute-Blatt: ein beendeter Termin verlaesst das Blatt (#1449)', () => withSheetEnv({}, (__test) => {
  const today = toLocalDateKey(new Date());
  const model = __test.buildTodayCockpitModel({
    upcomingEvents: [
      { id: 1, title: 'Fruehsport', start_datetime: `${today}T06:30:00`, end_datetime: `${today}T07:30:00` },
      { id: 2, title: 'Laeuft noch', start_datetime: `${today}T08:30:00`, end_datetime: `${today}T10:00:00` },
      { id: 3, title: 'Ganztags', start_datetime: today, all_day: 1 },
      eveningEvent(),
    ],
  }, [], { now: todayAt(9) });
  const titles = model.rows.map((row) => row.title);
  nodeAssert.ok(!titles.includes('Fruehsport'), `der beendete Termin ist weg, erhalten: ${titles}`);
  nodeAssert.ok(titles.includes('Laeuft noch'), 'ein laufender Termin bleibt');
  nodeAssert.ok(titles.includes('Ganztags'), 'ein Ganztagstermin endet nicht an seinem Tag');
}));

test('Termin-Kachel: beendete Termine treten zurueck, das Limit zaehlt nur Kommendes (#1449)', () => withSheetEnv({}, (__test) => {
  const today = toLocalDateKey(new Date());
  const ended = Array.from({ length: 5 }, (_, i) => ({
    id: 10 + i, title: `Vorbei ${i}`,
    start_datetime: `${today}T0${i + 1}:00:00`, end_datetime: `${today}T0${i + 1}:30:00`,
  }));
  const html = markupOf(__test.renderUpcomingEvents([...ended, eveningEvent()], { now: todayAt(19, 28) }));
  nodeAssert.match(html, /Elternabend/, 'der kommende Abendtermin steht in der Kachel');
  const endedRows = html.match(/event-item--ended/g) ?? [];
  nodeAssert.equal(endedRows.length, 2, 'die zwei juengsten beendeten stehen zurueckgetreten darueber');
  nodeAssert.match(html, /eventsEndedMore/, 'der Rest faltet sich in eine Zahl');
  nodeAssert.ok(html.indexOf('Vorbei 4') < html.indexOf('Elternabend'), 'Beendetes oberhalb des Kommenden');
  nodeAssert.ok(!html.includes('Vorbei 0'), 'aeltere beendete stehen nicht einzeln da');
}));

test('Notiz-Widget: nur der Auszug landet im DOM, nie der Volltext (Paket 3)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  // line-clamp kürzt rein visuell - Screenreader lasen die komplette Notiz vor.
  const secret = 'GEHEIMES-WLAN-PASSWORT-AM-ENDE';
  const long = `${'Wort '.repeat(60)}${secret}`;
  const html = markupOf(/** @type {(notes: Note[]) => unknown} */ (__test.renderPinnedNotes)(/** @type {Note[]} */ (/** @type {unknown} */ ([{ title: 'WLAN', content: long, color: '#FFEB3B', pinned: 1 }]))));
  nodeAssert.ok(!html.includes(secret), 'der Volltext (inkl. Ende) steht nicht im DOM');
  nodeAssert.match(html, /…/, 'der Auszug endet mit einer Ellipse');
});

test('Notiz-Widget: die Zeilenzahl kommt aus der Kachelgroesse, nicht aus einer festen Drei (#928)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  // Fuenf angepinnte Notizen - der Vorrat, den die Route seit #928 liefert.
  const notes = /** @type {Note[]} */ (/** @type {unknown} */ (['A', 'B', 'C', 'D', 'E'].map((titel, i) => ({
    id: i + 1, title: `Notiz ${titel}`, content: titel, pinned: 1,
  }))));
  // Was ohne Streckung steht: Zusatzzeilen (U14, `data-fill-row`) zeigt erst applyRowFill.
  const zeilen = (html) => (html.match(/<div class="note-item"[^>]*>/g) || []).filter((tag) => !tag.includes('data-fill-row')).length;

  // Die Standardgroesse der Kachel ist 1x2, also hoch: dort passen fuenf.
  // Genau hier stand der Fehler - die Kachel hatte den Platz und bekam drei.
  nodeAssert.equal(zeilen(markupOf(__test.renderPinnedNotes(notes, '1x2'))), 5,
    'die hohe Kachel zeigt nicht alle fuenf');
  nodeAssert.equal(zeilen(markupOf(__test.renderPinnedNotes(notes, '2x2'))), 5,
    'die grosse Kachel zeigt nicht alle fuenf');
  // Gegenprobe: die flache Kachel deckelt weiterhin, sonst quillt sie ueber.
  nodeAssert.equal(zeilen(markupOf(__test.renderPinnedNotes(notes, '1x1'))), 3,
    'die flache Kachel deckelt nicht mehr');
  nodeAssert.equal(zeilen(markupOf(__test.renderPinnedNotes(notes, '2x1'))), 3,
    'die breite flache Kachel deckelt nicht mehr');
  // Ohne Groesse (aeltere Aufrufer, __test-Tor) bleibt es beim flachen Wert -
  // die Kachel darf nicht ins Unbegrenzte kippen, nur weil niemand fragt.
  nodeAssert.equal(zeilen(markupOf(/** @type {(notes: Note[]) => unknown} */ (__test.renderPinnedNotes)(notes))), 3,
    'ohne Groesse wird nicht gedeckelt');
});

test('Tagesprogramm: Aufgaben-Zeile trägt den Quick-Action-Anker (Paket 2)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const todayStr = toLocalDateKey(new Date());
  const prevWindow = global.window;
  global.window = { yuvomi: null };
  try {
    const html = markupOf(__test.renderTodayCockpit(/** @type {OverviewData} */ ({
      urgentTasks: [{ id: 7, title: 'Zettel abgeben', due_date: todayStr, status: 'open' }],
    }), []));
    nodeAssert.match(html, /data-object-kind="task"/, 'Zeile deklariert ihre Objektart');
    nodeAssert.match(html, /data-object-id="7"/, 'Zeile trägt die Aufgaben-ID für das Quick-Action-Modal');
  } finally {
    global.window = prevWindow;
  }
});

test('Tagesprogramm: leerer Tag liefert Ausblick (nextUpcoming) und Erledigt-Zähler', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const todayStr = toLocalDateKey(new Date());
  const tomorrowStr = addLocalDays(todayStr, 1);

  const result = __test.buildTodayProgram(/** @type {OverviewData} */ ({
    upcomingEvents: [{ id: 9, title: 'Elternabend', start_datetime: `${tomorrowStr}T19:00:00` }],
    urgentTasks: [{ id: 4, title: 'Erst übermorgen', due_date: addLocalDays(todayStr, 2), status: 'open' }],
    tasksDoneToday: 2,
  }));

  nodeAssert.equal(result.rows.length, 0, 'keine Programmzeilen an einem leeren Tag');
  nodeAssert.equal(result.nextUpcoming?.id, 9, 'der nächste kommende Termin ist der Ausblick');
  nodeAssert.equal(result.tasksDoneToday, 2, 'der Erledigt-Zähler wird durchgereicht');
});

test('Tagesprogramm: eine begonnene Aufgabe sagt es in der Unterzeile (#1251)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const todayStr = toLocalDateKey(new Date());
  const result = __test.buildTodayProgram(/** @type {OverviewData} */ ({
    urgentTasks: [
      { id: 1, title: 'Offen', due_date: todayStr, due_time: '09:00:00', status: 'open' },
      { id: 2, title: 'Angefangen', due_date: todayStr, due_time: '10:00:00', status: 'in_progress' },
    ],
  }));
  const sub = Object.fromEntries(result.rows.map((r) => [r.title, r.sub]));
  nodeAssert.equal(sub.Offen, 'dashboard.todayTask', 'eine offene Aufgabe bleibt bei "Aufgabe"');
  nodeAssert.equal(sub.Angefangen, 'dashboard.todayTaskStarted', 'eine begonnene Aufgabe heisst "Aufgabe · begonnen"');

  // Als sichtbarer Text in der Karte, nicht als Symbol: so liest ihn auch ein Screenreader.
  const prevWindow = global.window;
  global.window = { yuvomi: null };
  try {
    const html = markupOf(__test.renderTodayCockpit(/** @type {OverviewData} */ ({ urgentTasks: [{ id: 2, title: 'Angefangen', due_date: todayStr, status: 'in_progress' }] }), []));
    nodeAssert.match(html, /<span class="today-cockpit-card__sub">dashboard\.todayTaskStarted<\/span>/,
      'die Unterzeile traegt das Wort als Text');
  } finally {
    global.window = prevWindow;
  }
});

test('Aufgaben-Kachel: begonnene Aufgabe traegt das Zeichen der Aufgabenliste, samt Wort (#1251)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const todayStr = toLocalDateKey(new Date());
  const html = markupOf(__test.renderUrgentTasks([
    { id: 1, title: 'Offen', priority: 'none', due_date: todayStr, status: 'open' },
    { id: 2, title: 'Angefangen', priority: 'none', due_date: todayStr, status: 'in_progress' },
  ]));
  const rows = html.split('class="list-row task-item"').slice(1);
  nodeAssert.equal(rows.length, 2);
  const [offen, angefangen] = rows;
  nodeAssert.match(angefangen, /class="task-status-btn task-status-btn--in_progress task-status-btn--static"[^>]*aria-hidden="true"/,
    'dasselbe Zeichen wie in der Aufgabenliste, als Dekoration');
  nodeAssert.match(angefangen, /<span class="sr-only">tasks\.statusInProgress<\/span>/,
    'der Status steht fuer Screenreader als Wort in der Zeile');
  nodeAssert.doesNotMatch(offen, /task-status-btn|tasks\.statusInProgress/,
    'eine offene Aufgabe bekommt kein viertes Zeichen');

  // Die Kachel laeuft auf `/`, wo tasks.css nicht geladen ist: ohne eigene Regel
  // in dashboard.css waere das Zeichen dort unsichtbar. Der Ring traegt die
  // Warnfarbe der Aufgabenliste, auf dem Telefon wie auf dem Desktop.
  const tile = overviewMarkup(html);
  const mark = elementOf(tile, '.task-item .task-status-btn--in_progress');
  for (const width of [390, 1440]) {
    const ring = DASH.value(mark, 'border', { env: { viewport: width }, pseudo: 'after' }) ?? '';
    nodeAssert.ok(ring.includes(token('--color-warning')),
      `${width}px: dashboard.css zeichnet den Ring in der Warnfarbe (${ring || 'kein Rand'})`);
    nodeAssert.ok(px(ring.split(' ')[0]) > 0, `${width}px: der Ring hat eine Strichstaerke (${ring})`);

    // Oeffnet man eine Aufgabe aus der Kachel, haengt `ensureTaskStyles()` tasks.css
    // fuer den Rest der Sitzung an - und dessen `.task-status-btn` hat die
    // Trefflaeche (44px) samt negativem Rand. Die Regel hier muss die Masse selbst
    // festlegen, sonst waechst der Ring in der Kachel mit (Review zu #1400).
    for (const prop of ['width', 'height']) {
      nodeAssert.equal(px(DASH.value(mark, prop, { env: { viewport: width } })), px(token('--space-5')),
        `${width}px: ${prop} des Zeichens ist --space-5 - sonst uebernimmt tasks.css die Trefflaeche, sobald es geladen ist`);
    }
    nodeAssert.equal(px(DASH.value(mark, 'margin-top', { env: { viewport: width } })), 0, `${width}px: kein Rand oben - sonst zieht der negative Rand aus tasks.css das Zeichen`);
  }
});

test('eventStartDate: ganztägige Termine (date-only) landen auf dem lokalen Kalendertag (Issue #466)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  // Google speichert ganztägige Termine als reines Datum "2026-07-10". `new Date()`
  // parst das als UTC-Mitternacht und verschiebt den Tag westlich von UTC um einen
  // Tag zurück. eventStartDate muss stattdessen den lokalen Kalendertag liefern.
  const d = __test.eventStartDate(/** @type {OverviewEvent} */ ({ start_datetime: '2026-07-10', all_day: 1 }));
  assert(d.getFullYear() === 2026, `Erwartet Jahr 2026, erhalten ${d.getFullYear()}`);
  assert(d.getMonth() === 6, `Erwartet Monat Juli (6), erhalten ${d.getMonth()}`);
  assert(d.getDate() === 10, `Erwartet Tag 10, erhalten ${d.getDate()}`);
  assert(d.getHours() === 0, `Erwartet lokale Mitternacht, erhalten ${d.getHours()}h`);
});

test('Today-Highlights zählt ganztägigen Termin von heute (date-only, Issue #466)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const todayStr = toLocalDateKey(new Date());

  const result = __test.buildTodayHighlights({
    events: [
      { id: 1, title: 'Ganztägig Heute', start_datetime: todayStr, all_day: 1 },
    ],
  });

  assert(result.eventCount === 1, `Erwartet 1 ganztägigen Termin für heute, erhalten ${result.eventCount}`);
  assert(result.nextEvent.title === 'Ganztägig Heute', 'Erwartet "Ganztägig Heute" als nächsten Termin');
});

test('Today-Meals-Widget rendert nur sichtbare Mahlzeit-Typen', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const html = markupOf(__test.renderTodayMeals(/** @type {MealEntry[]} */ ([
    { meal_type: 'breakfast', title: 'Haferbrei' },
    { meal_type: 'dinner', title: 'Pasta' },
    { meal_type: 'snack', title: 'Apfel' },
  ]), ['dinner', 'snack']));

  nodeAssert.ok(html.includes('data-type="dinner"'));
  nodeAssert.ok(html.includes('data-type="snack"'));
  nodeAssert.ok(!html.includes('data-type="breakfast"'));
  nodeAssert.ok(!html.includes('data-type="lunch"'));
});

// --------------------------------------------------------
// Tests: Dringende Aufgaben
// --------------------------------------------------------
const deadline48h = toLocalDateKey(new Date(Date.now() + 48 * 3600000));

test('Dringende Aufgaben: nur high/urgent mit Fälligkeit ≤ 48h und nicht done', () => {
  const tasks = db.prepare(`
    SELECT t.*, u.display_name AS assigned_name, u.avatar_color AS assigned_color
    FROM tasks t
    LEFT JOIN users u ON t.assigned_to = u.id
    WHERE t.priority IN ('high', 'urgent')
      AND t.status != 'done'
      AND (t.due_date IS NULL OR t.due_date <= ?)
    ORDER BY CASE t.priority WHEN 'urgent' THEN 0 ELSE 1 END, t.due_date ASC
    LIMIT 10
  `).all(deadline48h);

  assert(tasks.length === 2, `Erwartet 2 Aufgaben, erhalten ${tasks.length}`);
  assert(tasks[0].priority === 'urgent', 'Urgent zuerst');
  assert(tasks[0].assigned_name === 'Max Muster', 'assigned_name korrekt');
  assert(tasks[0].assigned_color === '#34C759', 'assigned_color korrekt');
});

test('Dringende Aufgaben: erledigte Aufgaben werden nicht angezeigt', () => {
  const tasks = db.prepare(`
    SELECT * FROM tasks
    WHERE priority IN ('high', 'urgent') AND status != 'done' AND due_date <= ?
  `).all(deadline48h);
  const doneTask = tasks.find((t) => t.title === 'Done Task');
  assert(!doneTask, 'Erledigte Aufgaben sollten gefiltert sein');
});

test('Dringende Aufgaben: Task mit Fälligkeit in 3 Tagen wird ausgeschlossen', () => {
  const tasks = db.prepare(`
    SELECT * FROM tasks
    WHERE priority IN ('high', 'urgent') AND status != 'done' AND due_date <= ?
  `).all(deadline48h);
  const farTask = tasks.find((t) => t.title === 'High Task in 3 Tagen');
  assert(!farTask, 'Aufgabe in 72h sollte nicht erscheinen');
});

// --------------------------------------------------------
// Tests: Anstehende Termine
// --------------------------------------------------------
test('Anstehende Termine: zukünftige Events, sortiert, max 5', () => {
  const now = new Date().toISOString();
  const events = db.prepare(`
    SELECT ce.*, u.display_name AS assigned_name, u.avatar_color AS assigned_color
    FROM calendar_events ce
    LEFT JOIN users u ON ce.assigned_to = u.id
    WHERE ce.start_datetime >= ?
    ORDER BY ce.start_datetime ASC
    LIMIT 5
  `).all(now);

  assert(events.length === 2, `Erwartet 2 Events, erhalten ${events.length}`);
  assert(events[0].title === 'Morgen-Meeting', 'Erstes Event ist das nächste');
  assert(events[0].assigned_color === '#34C759', 'assigned_color vom Join');
});

test('Anstehende Termine: Dashboard-Mapping erzeugt assigned_users Array (Issue #284)', () => {
  const raw = getUpcomingEvents(cdb, { userId: cuTheo, limit: 10 });
  const mapped = raw.map(({ assigned_users_json, ...event }) => {
    event.assigned_users = assigned_users_json ? JSON.parse(assigned_users_json) : [];
    return event;
  });

  const soccer = mapped.find((e) => e.title === 'Theodore Soccer Game');
  assert(soccer, 'Theodore Soccer Game muss im Ergebnis sein');
  assert(!('assigned_users_json' in soccer), 'assigned_users_json darf nicht im Ergebnis sein');
  assert(Array.isArray(soccer.assigned_users), 'assigned_users muss ein Array sein');
  assert(soccer.assigned_users.length === 2, `Erwartet 2 Einträge, erhalten ${soccer.assigned_users.length}`);
  assert('avatar_data' in soccer.assigned_users[0], 'avatar_data muss im User-Objekt enthalten sein');

  const fieldTrip = mapped.find((e) => e.title === 'Sofia Field Trip');
  assert(fieldTrip, 'Sofia Field Trip muss erscheinen');
  assert(Array.isArray(fieldTrip.assigned_users) && fieldTrip.assigned_users.length === 0,
    'Event ohne Zuweisung hat leeres assigned_users Array');
});

// --------------------------------------------------------
// Tests: Heutige Mahlzeiten
// --------------------------------------------------------
test('Heutige Mahlzeiten: nur heute, in korrekter Reihenfolge', () => {
  const meals = db.prepare(`
    SELECT * FROM meals WHERE date = ?
    ORDER BY CASE meal_type
      WHEN 'breakfast' THEN 0 WHEN 'lunch' THEN 1
      WHEN 'dinner' THEN 2 WHEN 'snack' THEN 3 END
  `).all(today);

  assert(meals.length === 2, `Erwartet 2 Mahlzeiten, erhalten ${meals.length}`);
  assert(meals[0].meal_type === 'breakfast', 'Frühstück zuerst');
  assert(meals[1].meal_type === 'dinner', 'Abendessen danach');
});

test('Heutige Mahlzeiten: morgige Mahlzeit nicht enthalten', () => {
  const meals = db.prepare(`SELECT * FROM meals WHERE date = ?`).all(today);
  const wrongMeal = meals.find((m) => m.title === 'Salat morgen');
  assert(!wrongMeal, 'Morgige Mahlzeit sollte nicht erscheinen');
});

// --------------------------------------------------------
// Tests: Angepinnte Notizen
// --------------------------------------------------------
test('Angepinnte Notizen: nur pinned=1, max 3', () => {
  const notes = db.prepare(`
    SELECT n.*, u.display_name AS author_name, u.avatar_color AS author_color
    FROM notes n
    LEFT JOIN users u ON n.created_by = u.id
    WHERE n.pinned = 1
    ORDER BY n.updated_at DESC
    LIMIT 3
  `).all();

  assert(notes.length === 1, `Erwartet 1 Notiz, erhalten ${notes.length}`);
  assert(notes[0].title === 'Pinnwand-Notiz', 'Korrekte Notiz');
  assert(notes[0].author_name === 'Anna Admin', 'author_name vom Join');
});

test('Angepinnte Notizen: nicht angepinnte werden ausgeschlossen', () => {
  const notes = db.prepare(`SELECT * FROM notes WHERE pinned = 1`).all();
  const unpinned = notes.find((n) => n.content === 'Nicht angepinnt');
  assert(!unpinned, 'Nicht angepinnte Notiz sollte gefiltert sein');
});

// --------------------------------------------------------
// Tests: Geburtstage
// --------------------------------------------------------
test('Saattag und Haushaltstag sind derselbe Tag', async () => {
  // Der Nagel, auf dem die halbe Datei haengt: 36 Stellen saeen ihre Daten mit
  // `toLocalDateKey()`, und der Server liest sie ueber die Haushaltszone zurueck.
  // Laufen die beiden auseinander, faellt nicht dieser Test, sondern irgendein
  // anderer, ein paar Stunden am Tag, und die Ursache steht nirgends. Deshalb
  // hier, mit Namen, und zwar an BEIDEN Enden des Tages.
  const { todayKey } = await import('../server/utils/timezone.js');
  for (const stunde of ['00:00:01', '12:00:00', '23:59:59']) {
    nodeAssert.equal(
      todayKey(db, new Date(`${today}T${stunde}`)),
      today,
      `Haushaltszone und Saatzone driften auseinander (${stunde}): ` +
      `sync_config sagt ${db.prepare("SELECT value FROM sync_config WHERE key='household_timezone'").get()?.value}`
    );
  }
});

/* Nachgesehen, weil ein Testfehler ueber Kalendertage sonst leicht einen
 * Produktfehler versteckt: hier ist keiner dahinter. Alle Aufrufer von
 * `hydrateBirthday` (server/routes/birthdays.js dreimal, server/routes/
 * dashboard.js ueber `hydrateBirthdayOccurrences`) uebergeben gar kein `from`
 * und bekommen `new Date()` - einen echten Zeitpunkt, den `todayKey` korrekt
 * in den Haushaltstag umrechnet. Nur der Test baute sich einen Zeitpunkt, der
 * nicht der Tag war, den er meinte.
 */
test('Geburtstage: haushaltsweit, sortiert nach nächstem Geburtstag', () => {
  const rows = db.prepare('SELECT * FROM birthdays ORDER BY name COLLATE NOCASE ASC').all();
  const birthdays = rows
    // Mittag des gesaeten Tages in der HAUSHALTSZONE, nicht 12:00 UTC. Mit dem
    // `Z` stand hier ein Instant, der ab einem Zonenversatz von +12 schon auf dem
    // FOLGETAG liegt: unter Pacific/Kiritimati (+14) hielt `hydrateBirthday` den
    // 11. fuer heute, waehrend die Saat auf dem 10. lag, und "Morgen Geburtstag"
    // bekam `days_until: 0`. Ohne das `Z` liest `new Date` lokal, also in
    // derselben Zone, aus der `toLocalDateKey()` den Saattag genommen hat.
    .map((row) => hydrateBirthday(db, row, new Date(`${today}T12:00:00`)))
    .sort((a, b) => a.days_until - b.days_until || a.name.localeCompare(b.name))
    .slice(0, 3);

  assert(rows.length === 3, `Erwartet 3 Geburtstage, erhalten ${rows.length}`);
  assert(birthdays[0].days_until === 0, 'Ein heutiger Geburtstag steht zuerst');
  assert(birthdays.some((birthday) => birthday.name === 'Heute Geburtstag' && birthday.days_until === 0),
    'Eigener heutiger Geburtstag muss enthalten sein');
  assert(birthdays.some((birthday) => birthday.name === 'Anderer Nutzer'), 'Geburtstag eines anderen Nutzers muss enthalten sein');
});

/* Und die Zone einmal WEG von der des Rechners.
 *
 * Die geteilte Datenbank oben setzt `household_timezone` bewusst auf die Zone
 * der Maschine, damit Saattag und Haushaltstag zusammenfallen. Der Preis dafuer
 * ist, dass in dieser Datenbank beide Uhren dasselbe sagen: ob `hydrateBirthday`
 * den Stichtag aus der HAUSHALTSZONE nimmt oder einfach aus der des Servers,
 * ist dort nicht zu unterscheiden. Der Waechter `Saattag und Haushaltstag sind
 * derselbe Tag` bliebe gruen, wenn jemand die Haushaltszone ganz herausnaehme.
 *
 * Diese Probe stellt deshalb eine eigene Datenbank hin, in der die
 * Haushaltszone NICHT die der Maschine ist, und liest EINEN Zeitpunkt zweimal,
 * in zwei Zonen beiderseits der Datumsgrenze. Weil beide Antworten aus
 * demselben Zeitpunkt kommen und sich unterscheiden MUESSEN, kann keine
 * Fassung sie erfuellen, die stattdessen die Zone der Maschine liest - die ist
 * innerhalb eines Laufs konstant.
 */
test('Geburtstage: der Stichtag folgt der Haushaltszone, nicht der des Servers', () => {
  const zdb = openSchemaDb(); // sync_config traegt die Haushaltszone, hier bewusst eine fremde

  const zoneUser = zdb.prepare(`INSERT INTO users (username, display_name, password_hash, avatar_color)
    VALUES ('zonen-test', 'Zonen Test', 'x', '#FF9500')`).run().lastInsertRowid;
  zdb.prepare(`INSERT INTO birthdays (name, birth_date, created_by)
    VALUES ('Zonenkind', '2012-06-16', ?)`).run(zoneUser);
  const row = zdb.prepare('SELECT * FROM birthdays').get();

  const setZone = (zone) => zdb.prepare(`
    INSERT INTO sync_config (key, value) VALUES ('household_timezone', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(zone);

  // EIN Zeitpunkt, der die Zonen trennt: 2026-06-15T12:00:00Z ist in Kiritimati
  // (+14) bereits der 16. um 02:00, in Los Angeles (-7) noch der 15. um 05:00.
  const at = new Date('2026-06-15T12:00:00Z');

  setZone('Pacific/Kiritimati');
  const east = hydrateBirthday(zdb, row, at);
  assert(east.days_until === 0,
    `Haushalt auf Kiritimati: am 16. ist der Geburtstag heute, erhalten days_until=${east.days_until} (next_birthday ${east.next_birthday})`);

  setZone('America/Los_Angeles');
  const west = hydrateBirthday(zdb, row, at);
  assert(west.days_until === 1,
    `Haushalt auf Los Angeles: derselbe Zeitpunkt ist noch der 15., der Geburtstag also morgen, erhalten days_until=${west.days_until} (next_birthday ${west.next_birthday})`);

  // Und die beiden muessen sich unterscheiden - sonst hat die Zone gar nichts
  // entschieden und beide Zweige lasen dieselbe (Server-)Uhr.
  assert(east.days_until !== west.days_until,
    'derselbe Zeitpunkt muss in beiden Haushaltszonen einen anderen Stichtag ergeben');
});

test('Dashboard-Geburtstagswidget lädt Geburtstage haushaltsweit (Issue #406)', async () => {
  const { get } = await import('../server/db.js');
  const { createCalendarApp } = await import('./calendar-app.js');
  const routeDb = get();

  routeDb.prepare("DELETE FROM reminders WHERE created_by IN (SELECT id FROM users WHERE username LIKE 'dashboard-birthday-%')").run();
  routeDb.prepare("DELETE FROM calendar_events WHERE created_by IN (SELECT id FROM users WHERE username LIKE 'dashboard-birthday-%')").run();
  routeDb.prepare("DELETE FROM birthdays WHERE created_by IN (SELECT id FROM users WHERE username LIKE 'dashboard-birthday-%')").run();
  routeDb.prepare("DELETE FROM users WHERE username LIKE 'dashboard-birthday-%'").run();

  const routeUser1 = routeDb.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-birthday-owner', 'Owner', 'x', '#007AFF', 'admin')
  `).run().lastInsertRowid;
  const routeUser2 = routeDb.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-birthday-other', 'Other', 'x', '#34C759', 'member')
  `).run().lastInsertRowid;

  routeDb.prepare('INSERT INTO birthdays (name, birth_date, name_day, created_by) VALUES (?, ?, ?, ?)')
    .run('Widget Owner Today', `2012-${today.slice(5)}`, today.slice(5), routeUser1);
  routeDb.prepare('INSERT INTO birthdays (name, birth_date, created_by) VALUES (?, ?, ?)')
    .run('Widget Other Today', `2011-${today.slice(5)}`, routeUser2);

  const app = await createCalendarApp({
    mount: ['dashboard'],
    auth: (req, _res, next) => {
      req.authUserId = routeUser1;
      req.session = { userId: routeUser1 };
      next();
    },
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/dashboard/`);
    const body = await response.json();
    const names = body.birthdays.map((birthday) => birthday.name);

    nodeAssert.equal(response.status, 200);
    nodeAssert.equal(body.birthdayCount, 2);
    // Die Kachel-Badge zaehlt Anlaesse, nicht Personen: zwei Menschen, einer
    // davon mit Namenstag, sind drei Zeilen (Critique 2026-09-23).
    nodeAssert.equal(body.birthdayTotal, 3);
    nodeAssert.ok(names.includes('Widget Other Today'), 'Dashboard widget must include birthdays created by other users');
    const ownerRows = body.birthdays.filter((item) => item.name === 'Widget Owner Today');
    nodeAssert.deepEqual(
      ownerRows.map((item) => item.kind).sort(),
      ['birthday', 'name_day'],
      'the same person appears as separate birthday and name-day occurrences',
    );
    const nameDay = ownerRows.find((item) => item.kind === 'name_day');
    nodeAssert.equal(nameDay.days_until, 0);
    nodeAssert.equal(nameDay.next_date, today);
    nodeAssert.equal(nameDay.next_age, null);
    nodeAssert.equal(body.birthdaySoonCount, 3, 'the three-day badge counts both occurrence kinds exactly once');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Dashboard-Endpoint filtert heutige Mahlzeiten nach sichtbaren Typen', async () => {
  const { get } = await import('../server/db.js');
  const { createCalendarApp } = await import('./calendar-app.js');
  const routeDb = get();
  const previousMealTypes = routeDb.prepare('SELECT value FROM sync_config WHERE key = ?').get('visible_meal_types')?.value ?? null;

  routeDb.prepare("DELETE FROM meals WHERE created_by IN (SELECT id FROM users WHERE username LIKE 'dashboard-meals-%')").run();
  routeDb.prepare("DELETE FROM users WHERE username LIKE 'dashboard-meals-%'").run();

  const routeUser = routeDb.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-meals-owner', 'Meal Owner', 'x', '#007AFF', 'admin')
  `).run().lastInsertRowid;

  routeDb.prepare(`
    INSERT INTO meals (date, meal_type, title, created_by)
    VALUES (?, ?, ?, ?)
  `).run(today, 'breakfast', 'Hidden Breakfast', routeUser);
  routeDb.prepare(`
    INSERT INTO meals (date, meal_type, title, created_by)
    VALUES (?, ?, ?, ?)
  `).run(today, 'dinner', 'Visible Dinner', routeUser);
  routeDb.prepare(`
    INSERT INTO sync_config (key, value)
    VALUES ('visible_meal_types', 'dinner')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run();

  const app = await createCalendarApp({
    mount: ['dashboard'],
    auth: (req, _res, next) => {
      req.authUserId = routeUser;
      req.session = { userId: routeUser };
      next();
    },
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/dashboard/`);
    const body = await response.json();

    nodeAssert.equal(response.status, 200);
    nodeAssert.deepEqual(body.todayMeals.map((meal) => meal.meal_type), ['dinner']);
    nodeAssert.equal(body.todayMeals[0].title, 'Visible Dinner');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (previousMealTypes === null) {
      routeDb.prepare('DELETE FROM sync_config WHERE key = ?').run('visible_meal_types');
    } else {
      routeDb.prepare(`
        INSERT INTO sync_config (key, value)
        VALUES ('visible_meal_types', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `).run(previousMealTypes);
    }
    routeDb.prepare("DELETE FROM meals WHERE created_by IN (SELECT id FROM users WHERE username LIKE 'dashboard-meals-%')").run();
    routeDb.prepare("DELETE FROM users WHERE username LIKE 'dashboard-meals-%'").run();
  }
});

// Die Rangfolge nach Punkten ist mit der Critique 2026-09-23 entfallen: wer
// freigibt, sieht die Kinder nach NAMEN, und die Sicht haengt an der Rolle
// (authRole). Die Sichten einzeln prueft test/test-dashboard-rewards.js.
test('Dashboard-Endpoint: Belohnungen liefert Punktestand, Teilnehmerzahl und offene Freigaben', async () => {
  const { get } = await import('../server/db.js');
  const { createCalendarApp } = await import('./calendar-app.js');
  const routeDb = get();

  routeDb.prepare("DELETE FROM users WHERE username LIKE 'dashboard-rewards-%'").run();

  const parent = routeDb.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-rewards-parent', 'Rewards Parent', 'x', '#007AFF', 'admin')
  `).run().lastInsertRowid;
  const kidA = routeDb.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-rewards-kid-a', 'Kid A', 'x', '#34C759', 'member')
  `).run().lastInsertRowid;
  const kidB = routeDb.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-rewards-kid-b', 'Kid B', 'x', '#FF9500', 'member')
  `).run().lastInsertRowid;

  for (const uid of [kidA, kidB]) {
    routeDb.prepare('INSERT INTO reward_participants (user_id, enabled) VALUES (?, 1)').run(uid);
  }
  routeDb.prepare("INSERT INTO reward_ledger (user_id, delta, type) VALUES (?, 30, 'earn')").run(kidA);
  routeDb.prepare("INSERT INTO reward_ledger (user_id, delta, type) VALUES (?, 80, 'earn')").run(kidB);
  routeDb.prepare(`INSERT INTO reward_redemptions (user_id, reward_name, cost, status)
    VALUES (?, 'Kino', 50, 'pending')`).run(kidB);

  const app = await createCalendarApp({
    mount: ['dashboard'],
    auth: (req, _res, next) => { req.authUserId = parent; req.authRole = 'admin'; req.session = { userId: parent }; next(); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const body = await (await fetch(`http://127.0.0.1:${server.address().port}/api/v1/dashboard/`)).json();
    const names = body.rewards.standings.map((s) => s.display_name);
    nodeAssert.equal(body.rewards.view, 'approver');
    nodeAssert.equal(names[0], 'Kid A', 'nach Namen, nicht nach Saldo - Kid B hat mehr und steht nicht vorn');
    nodeAssert.ok(names.includes('Kid A'), 'zweiter Teilnehmer ist enthalten');
    nodeAssert.ok(!names.includes('Rewards Parent'), 'Nicht-Teilnehmer erscheinen nicht');
    nodeAssert.equal(body.rewards.standings.find((s) => s.display_name === 'Kid B').balance, 80);
    nodeAssert.equal(body.rewards.participantCount, 2);
    nodeAssert.equal(body.rewards.pending, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    routeDb.prepare("DELETE FROM users WHERE username LIKE 'dashboard-rewards-%'").run();
  }
});

test('Dashboard-Endpoint: Gesundheit zählt heute fällige eigene Dosen und Nachbestellungen', async () => {
  const { get } = await import('../server/db.js');
  const { createCalendarApp } = await import('./calendar-app.js');
  const routeDb = get();

  routeDb.prepare("DELETE FROM users WHERE username LIKE 'dashboard-health-%'").run();
  const owner = routeDb.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-health-owner', 'Health Owner', 'x', '#007AFF', 'admin')
  `).run().lastInsertRowid;
  const other = routeDb.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-health-other', 'Health Other', 'x', '#34C759', 'member')
  `).run().lastInsertRowid;

  // Familiensichtbares Medikament mit täglichem Plan (days_mask NULL) → heute fällig.
  const famMed = routeDb.prepare(`
    INSERT INTO medications (user_id, name, active, visibility) VALUES (?, 'Vitamin D', 1, 'family')
  `).run(owner).lastInsertRowid;
  routeDb.prepare(`
    INSERT INTO medication_schedules (medication_id, time_of_day, days_mask, active) VALUES (?, '08:00', NULL, 1)
  `).run(famMed);
  // Familiensichtbar, niedriger Bestand, ohne Plan → zählt als Nachbestellung, nicht als Dosis.
  routeDb.prepare(`
    INSERT INTO medications (user_id, name, active, visibility, stock_qty, refill_threshold)
    VALUES (?, 'Ibuprofen', 1, 'family', 2, 5)
  `).run(owner);
  // Eigenes privates Medikament mit Plan → zählt auf dem persönlichen Dashboard mit.
  const privMed = routeDb.prepare(`
    INSERT INTO medications (user_id, name, active, visibility) VALUES (?, 'Privat-Med', 1, 'private')
  `).run(owner).lastInsertRowid;
  routeDb.prepare(`
    INSERT INTO medication_schedules (medication_id, time_of_day, days_mask, active) VALUES (?, '09:00', NULL, 1)
  `).run(privMed);
  // Fremdes Medikament, familiensichtbar, früheste Zeit + niedriger Bestand → darf weder
  // als Dosis noch als nextDose noch als Nachbestellung erscheinen (Issue #592).
  const foreignMed = routeDb.prepare(`
    INSERT INTO medications (user_id, name, active, visibility, stock_qty, refill_threshold)
    VALUES (?, 'Fremd-Med', 1, 'family', 0, 5)
  `).run(other).lastInsertRowid;
  routeDb.prepare(`
    INSERT INTO medication_schedules (medication_id, time_of_day, days_mask, active) VALUES (?, '05:00', NULL, 1)
  `).run(foreignMed);

  // Lokaler Tagesschlüssel wie im Handler (lokales Kalenderdatum), damit die
  // medication_logs-Zuordnung (substr(scheduled_at,1,10)) auch westlich von UTC greift.
  const localKey = toLocalDateKey(new Date());

  // Zusätzlicher familiensichtbarer Med mit gesetzter days_mask=127 (jeder Wochentag) →
  // deckt den Nicht-NULL-Maskenzweig ab und ist mit 07:00 die früheste offene Dosis.
  const dailyMed = routeDb.prepare(`
    INSERT INTO medications (user_id, name, active, visibility) VALUES (?, 'Tagesmed', 1, 'family')
  `).run(owner).lastInsertRowid;
  routeDb.prepare(`
    INSERT INTO medication_schedules (medication_id, time_of_day, days_mask, active) VALUES (?, '07:00', 127, 1)
  `).run(dailyMed);
  // Plan startet erst in ferner Zukunft → heute nicht fällig (start_date-Zweig).
  const futureMed = routeDb.prepare(`
    INSERT INTO medications (user_id, name, active, visibility) VALUES (?, 'Zukunftsmed', 1, 'family')
  `).run(owner).lastInsertRowid;
  routeDb.prepare(`
    INSERT INTO medication_schedules (medication_id, time_of_day, days_mask, start_date, active) VALUES (?, '06:00', NULL, '2099-12-31', 1)
  `).run(futureMed);
  // Plan bereits abgelaufen → heute nicht fällig (end_date-Zweig).
  const endedMed = routeDb.prepare(`
    INSERT INTO medications (user_id, name, active, visibility) VALUES (?, 'Abgelaufenmed', 1, 'family')
  `).run(owner).lastInsertRowid;
  routeDb.prepare(`
    INSERT INTO medication_schedules (medication_id, time_of_day, days_mask, end_date, active) VALUES (?, '06:30', NULL, '2000-01-01', 1)
  `).run(endedMed);
  // Fällig + heute bereits genommen → zählt als dosesTaken, nicht als nextDose.
  const takenMed = routeDb.prepare(`
    INSERT INTO medications (user_id, name, active, visibility) VALUES (?, 'Genommenmed', 1, 'family')
  `).run(owner).lastInsertRowid;
  routeDb.prepare(`
    INSERT INTO medication_schedules (medication_id, time_of_day, days_mask, active) VALUES (?, '10:00', NULL, 1)
  `).run(takenMed);
  routeDb.prepare(`
    INSERT INTO medication_logs (medication_id, scheduled_at, status) VALUES (?, ?, 'taken')
  `).run(takenMed, `${localKey}T10:00:00`);
  // Fällig + heute ausgelassen → zählt als dosesSkipped.
  const skippedMed = routeDb.prepare(`
    INSERT INTO medications (user_id, name, active, visibility) VALUES (?, 'Ausgelassenmed', 1, 'family')
  `).run(owner).lastInsertRowid;
  routeDb.prepare(`
    INSERT INTO medication_schedules (medication_id, time_of_day, days_mask, active) VALUES (?, '11:00', NULL, 1)
  `).run(skippedMed);
  routeDb.prepare(`
    INSERT INTO medication_logs (medication_id, scheduled_at, status) VALUES (?, ?, 'skipped')
  `).run(skippedMed, `${localKey}T11:00:00`);

  const app = await createCalendarApp({
    mount: ['dashboard'],
    auth: (req, _res, next) => { req.authUserId = owner; req.session = { userId: owner }; next(); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const body = await (await fetch(`http://127.0.0.1:${server.address().port}/api/v1/dashboard/`)).json();
    nodeAssert.equal(body.health.hasMeds, true);
    // Fällig heute: Tagesmed (07:00), Vitamin D (08:00), Privat-Med (09:00),
    // Genommenmed (10:00), Ausgelassenmed (11:00). Zukunfts-/Abgelaufen-Plan zählen
    // nicht; das fremde Med (05:00) ist trotz visibility='family' ausgeschlossen.
    nodeAssert.equal(body.health.dosesTotal, 5, 'fünf eigene, heute fällige Dosen (zukunft/abgelaufen/fremd ausgeschlossen)');
    nodeAssert.equal(body.health.dosesTaken, 1, 'die geloggte Einnahme zählt als genommen');
    nodeAssert.equal(body.health.dosesSkipped, 1, 'die geloggte Auslassung zählt als ausgelassen');
    nodeAssert.equal(body.health.nextDose.name, 'Tagesmed', 'früheste eigene offene Dosis (07:00) ist die nächste');
    nodeAssert.equal(body.health.lowStockCount, 1, 'nur der eigene niedrige Bestand wird gezählt');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    routeDb.prepare("DELETE FROM users WHERE username LIKE 'dashboard-health-%'").run();
  }
});

test('Dashboard-Endpoint: Haushaltshilfe meldet Anwesenheit, Monatsbesuche und offenen Betrag', async () => {
  const { get } = await import('../server/db.js');
  const { createCalendarApp } = await import('./calendar-app.js');
  const routeDb = get();

  routeDb.prepare("DELETE FROM users WHERE username LIKE 'dashboard-hk-%'").run();
  const owner = routeDb.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-hk-owner', 'HK Owner', 'x', '#007AFF', 'admin')
  `).run().lastInsertRowid;
  const helperUser = routeDb.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-hk-helper', 'Maria', 'x', '#34C759', 'member')
  `).run().lastInsertRowid;
  const workerId = routeDb.prepare(`
    INSERT INTO housekeeping_workers (user_id, daily_rate) VALUES (?, 40)
  `).run(helperUser).lastInsertRowid;

  // Offene Sitzung heute → Anwesenheit. check_in mit lokalem Monat.
  routeDb.prepare(`
    INSERT INTO housekeeping_work_sessions (check_in, check_out, daily_rate, extras, worker_id, created_by)
    VALUES (?, NULL, 40, 0, ?, ?)
  `).run(`${today}T09:00:00`, workerId, owner);
  // Abgeschlossene, unbezahlte Sitzung diesen Monat.
  routeDb.prepare(`
    INSERT INTO housekeeping_work_sessions (check_in, check_out, daily_rate, extras, paid_at, worker_id, created_by)
    VALUES (?, ?, 40, 10, NULL, ?, ?)
  `).run(`${currentMonth}-01T09:00:00`, `${currentMonth}-01T13:00:00`, workerId, owner);

  const app = await createCalendarApp({
    mount: ['dashboard'],
    auth: (req, _res, next) => { req.authUserId = owner; req.session = { userId: owner }; next(); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const body = await (await fetch(`http://127.0.0.1:${server.address().port}/api/v1/dashboard/`)).json();
    nodeAssert.equal(body.housekeeping.configured, true);
    nodeAssert.equal(body.housekeeping.present, true);
    nodeAssert.equal(body.housekeeping.workerName, 'Maria');
    nodeAssert.equal(body.housekeeping.visitsThisMonth, 1, 'nur abgeschlossene Sitzungen zählen als Besuch');
    nodeAssert.equal(body.housekeeping.unpaidAmount, 50, 'daily_rate 40 + extras 10, unbezahlt');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    routeDb.prepare("DELETE FROM users WHERE username LIKE 'dashboard-hk-%'").run();
  }
});

test('Dashboard-Endpoint: dringende Aufgaben, anstehende Termine, Einkaufslisten und Sparziel', async () => {
  const { get } = await import('../server/db.js');
  const { createCalendarApp } = await import('./calendar-app.js');
  const routeDb = get();

  routeDb.prepare("DELETE FROM budget_plans WHERE category = '__savings__'").run();
  routeDb.prepare("DELETE FROM users WHERE username LIKE 'dashboard-widgets-%'").run();
  const owner = routeDb.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-widgets-owner', 'Widget Owner', 'x', '#007AFF', 'admin')
  `).run().lastInsertRowid;

  // Offene, dringende Aufgabe mit Zuweisung → deckt die urgentTasks-Map + addAssignedUsers.
  const taskId = routeDb.prepare(`
    INSERT INTO tasks (title, priority, status, due_date, visibility, created_by, assigned_to)
    VALUES ('Widget Urgent', 'urgent', 'open', ?, 'all', ?, ?)
  `).run(today, owner, owner).lastInsertRowid;
  routeDb.prepare('INSERT INTO task_assignments (task_id, user_id) VALUES (?, ?)').run(taskId, owner);

  // Abgelegte Aufgabe (#688): steht weiter auf 'open' und wäre damit vor dem Fix
  // in "Heute auf einen Blick" gelandet - dort ließ sie sich aber nicht öffnen,
  // weil die Liste sie ausblendet.
  routeDb.prepare(`
    INSERT INTO tasks (title, priority, status, due_date, visibility, created_by, assigned_to, archived_at)
    VALUES ('Widget Abgelegt', 'urgent', 'open', ?, 'all', ?, ?, '2026-08-01T10:00:00Z')
  `).run(today, owner, owner);

  // Anstehender Termin mit Zuweisung → deckt die upcomingEvents-Map (assigned_users).
  const eventId = routeDb.prepare(`
    INSERT INTO calendar_events (title, start_datetime, visibility, created_by, assigned_to)
    VALUES ('Widget Termin', ?, 'all', ?, ?)
  `).run(`${in72h}T09:00:00`, owner, owner).lastInsertRowid;
  routeDb.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(eventId, owner);

  // Einkaufsliste mit offenen Artikeln → deckt die innere Items-Schleife.
  const listId = routeDb.prepare(`
    INSERT INTO shopping_lists (name, created_by) VALUES ('Widget Einkauf', ?)
  `).run(owner).lastInsertRowid;
  routeDb.prepare('INSERT INTO shopping_items (list_id, name, is_checked) VALUES (?, ?, 0)').run(listId, 'Milch');
  routeDb.prepare('INSERT INTO shopping_items (list_id, name, is_checked) VALUES (?, ?, 0)').run(listId, 'Brot');
  routeDb.prepare('INSERT INTO shopping_items (list_id, name, is_checked) VALUES (?, ?, 1)').run(listId, 'Butter (erledigt)');

  // Heute fällige, bereits erledigte Aufgabe → deckt tasksDoneToday („Alles
  // erledigt"-Zustand des Tagesprogramms). Lokaler Datumsschlüssel, nicht UTC:
  // der Server vergleicht mit todayLocalKey (exakte Gleichheit).
  routeDb.prepare(`
    INSERT INTO tasks (title, priority, status, due_date, visibility, created_by, assigned_to)
    VALUES ('Widget Erledigt', 'medium', 'done', ?, 'all', ?, ?)
  `).run(toLocalDateKey(new Date()), owner, owner);

  // Monats-Sparziel (Budgetplan) → deckt den savingsGoal-Zweig.
  routeDb.prepare("INSERT INTO budget_plans (category, amount) VALUES ('__savings__', 500)").run();

  const app = await createCalendarApp({
    mount: ['dashboard'],
    auth: (req, _res, next) => { req.authUserId = owner; req.session = { userId: owner }; next(); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const body = await (await fetch(`http://127.0.0.1:${server.address().port}/api/v1/dashboard/`)).json();

    const urgent = body.urgentTasks.find((t) => t.title === 'Widget Urgent');
    nodeAssert.ok(urgent, 'dringende Aufgabe erscheint im Widget');
    nodeAssert.ok(Array.isArray(urgent.assigned_users), 'assigned_users ist ein Array (addAssignedUsers lief)');
    nodeAssert.equal(urgent.assigned_users.length, 1, 'die eine Zuweisung ist enthalten');
    nodeAssert.equal(urgent.assigned_users_json, undefined, 'das rohe JSON-Feld wird entfernt');
    // Die Uebersicht zeigt "begonnen" aus diesem Feld (#1251) - faellt es aus
    // der Abfrage, sieht jede Aufgabe wieder offen aus.
    nodeAssert.equal(urgent.status, 'open', 'der Status wird mitgeliefert (#1251)');
    nodeAssert.equal(
      body.urgentTasks.find((t) => t.title === 'Widget Abgelegt'),
      undefined,
      'abgelegte Aufgaben bleiben aus "Heute auf einen Blick" (#688)',
    );

    const upcoming = body.upcomingEvents.find((e) => e.title === 'Widget Termin');
    nodeAssert.ok(upcoming, 'anstehender Termin erscheint im Widget');
    nodeAssert.ok(Array.isArray(upcoming.assigned_users), 'assigned_users am Termin ist ein Array');

    const list = body.shoppingLists.find((l) => l.name === 'Widget Einkauf');
    nodeAssert.ok(list, 'Einkaufsliste mit offenen Artikeln erscheint');
    nodeAssert.equal(list.open_count, 2, 'nur die zwei offenen Artikel zählen');
    nodeAssert.equal(list.items.length, 2, 'die innere Items-Liste enthält nur offene Artikel');
    nodeAssert.ok(list.items.every((i) => i.is_checked === 0), 'kein erledigter Artikel in der Items-Liste');

    nodeAssert.equal(body.budget.savingsGoal, 500, 'Sparziel wird aus dem Budgetplan gelesen');

    // „Heute dran"-Karte: die Pro-Mitglied-Last kommt serverseitig aggregiert,
    // nicht aus dem 5er-Limit von urgentTasks.
    const memberLoad = body.memberTodayTasks.find((m) => m.user_id === owner);
    nodeAssert.ok(memberLoad, 'Pro-Mitglied-Zeile für den Owner vorhanden');
    nodeAssert.equal(memberLoad.open_count, 1, 'genau die eine offene, heute fällige Aufgabe zählt (Abgelegtes zählt nicht)');

    nodeAssert.equal(body.tasksDoneToday, 1, 'heute fällige erledigte Aufgabe wird gezählt');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    routeDb.prepare("DELETE FROM budget_plans WHERE category = '__savings__'").run();
    routeDb.prepare("DELETE FROM users WHERE username LIKE 'dashboard-widgets-%'").run();
  }
});

test('Dashboard-Endpoint: fehlender Auth-Kontext führt zu 500 (kritischer Fehlerpfad)', async () => {
  const { createCalendarApp } = await import('./calendar-app.js');

  // Middleware setzt weder authUserId noch session → der Handler wirft beim Lesen von
  // req.session.userId, und der zentrale Fehlerhandler liefert die 500-Antwort
  // (seit #2810 Gruppe 10a Schritt b; vorher ein eigener Satz der Route).
  const app = await createCalendarApp({
    mount: ['dashboard'],
    auth: (req, _res, next) => { next(); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/dashboard/`);
    nodeAssert.equal(response.status, 500);
    const body = await response.json();
    nodeAssert.equal(body.code, 500);
    nodeAssert.equal(body.error, 'Internal server error.');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// --------------------------------------------------------
// Tests: Budget
// --------------------------------------------------------
test('Budget: Monatswerte für Einnahmen, Ausgaben, Saldo und Top-Ausgabe', () => {
  const from = `${currentMonth}-01`;
  const to = `${currentMonth}-31`;
  const totals = db.prepare(`
    SELECT
      SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END) AS income,
      SUM(CASE WHEN amount < 0 THEN amount ELSE 0 END) AS expenses,
      SUM(amount) AS balance,
      COUNT(*) AS entry_count
    FROM budget_entries
    WHERE date BETWEEN ? AND ?
  `).get(from, to);

  const topExpense = db.prepare(`
    SELECT category, SUM(amount) AS amount
    FROM budget_entries
    WHERE amount < 0 AND date BETWEEN ? AND ?
    GROUP BY category
    ORDER BY ABS(SUM(amount)) DESC
    LIMIT 1
  `).get(from, to);

  assert(totals.income === 3000, `Einnahmen sollten 3000 sein, erhalten ${totals.income}`);
  assert(Math.abs(totals.expenses) === 1650, `Ausgaben sollten 1650 sein, erhalten ${totals.expenses}`);
  assert(totals.balance === 1350, `Saldo sollte 1350 sein, erhalten ${totals.balance}`);
  assert(totals.entry_count === 3, `Erwartet 3 Einträge, erhalten ${totals.entry_count}`);
  assert(topExpense.category === 'housing', 'Wohnen sollte Top-Ausgabenkategorie sein');
});

// --------------------------------------------------------
// Tests: getUpcomingEvents (geteilte Dashboard/Kalender-Logik)
// Regression für Issue #224: wiederkehrende Termine, deren Master-Start in
// der Vergangenheit liegt, müssen auf der Übersicht erscheinen.
// --------------------------------------------------------

// Eigene DB mit vollem Schema aus der Baseline (test/helpers/schema-db.js): die
// echten Abfragen (SOURCE_CALENDAR_JOIN, cal_color, Geburtstags-Join) laufen
// gegen die Spalten, die eine Installation wirklich hat.
const cdb = openSchemaDb();

const cu1 = cdb.prepare(`INSERT INTO users (username, display_name, password_hash, avatar_color)
  VALUES ('theodore', 'Theodore', 'x', '#34C759')`).run();
const cu2 = cdb.prepare(`INSERT INTO users (username, display_name, password_hash, avatar_color)
  VALUES ('sofia', 'Sofia', 'x', '#AF52DE')`).run();
const cuTheo = cu1.lastInsertRowid;
const cuSofia = cu2.lastInsertRowid;

function insertEvent(fields) {
  const cols = Object.keys(fields);
  const placeholders = cols.map(() => '?').join(', ');
  const r = cdb.prepare(`INSERT INTO calendar_events (${cols.join(', ')}) VALUES (${placeholders})`)
    .run(...cols.map((c) => fields[c]));
  return r.lastInsertRowid;
}

const isoIn = (ms) => new Date(Date.now() + ms).toISOString().slice(0, 19);
const HOUR = 3600000;
const DAY = 24 * HOUR;
// Kalendertag in der LOKALEN Zone, als YYYY-MM-DD.
//
// Diese Datei prueft ab Zeile ~1950 selbst, dass die Dashboard-ROUTE ihren
// Kalendertag nicht aus `toISOString()` zieht - und benutzte fuer ihre eigenen
// Testdaten genau dieses Muster. `getUpcomingEvents` vergleicht gegen den
// lokalen Tag, `insertEvent` speichert Wanduhrzeit ohne Zone: ein aus UTC
// gebildetes Datum liegt oestlich von UTC zwischen lokaler und UTC-Mitternacht
// einen Tag zu frueh. Zwischen 00:00 und 02:00 MESZ fielen drei Tests um und
// rissen die gesamte npm-test-Kette mit, waehrend die CI in UTC laeuft und
// davon nie etwas sah. Das ist die Falle aus CLAUDE.md, nur spiegelverkehrt:
// dort kippt der Tag westlich von UTC, hier oestlich.
const localDateKey = (date = new Date()) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

// Tagesbeginn heute: immer "heute" und nie in der Zukunft, anders als now-Nh.
const todayStartIso = () => `${localDateKey()}T00:00:00`;

// Wiederkehrender Wochentermin, dessen Master-Start 14 Tage in der Vergangenheit liegt.
// Die nächste Instanz liegt in 7 Tagen relativ zum Master, also innerhalb des Fensters.
const recurStart = isoIn(-14 * DAY + 5 * HOUR);
const recurId = insertEvent({
  title: "Sofia Field Trip",
  start_datetime: recurStart,
  recurrence_rule: 'FREQ=WEEKLY;INTERVAL=1',
  created_by: cuSofia,
  assigned_to: cuSofia,
});

// Nicht-wiederkehrender Termin in der Vergangenheit -> darf NICHT erscheinen.
insertEvent({ title: 'Past one-off', start_datetime: isoIn(-2 * DAY), created_by: cuTheo });

// Termin von heute Morgen (Vergangenheit, aber noch heute) -> bei fromToday erscheinen.
insertEvent({ title: 'Morning Meeting Today', start_datetime: todayStartIso(), created_by: cuTheo });

// Nicht-wiederkehrender Termin in der Zukunft -> erscheint.
// Beiden Nutzern (Theo + Sofia) zugewiesen – für Issue #284 (assigned_users im Dashboard).
const soccerId = insertEvent({ title: 'Theodore Soccer Game', start_datetime: isoIn(3 * DAY), created_by: cuTheo });
cdb.prepare(`INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)`).run(soccerId, cuTheo);
cdb.prepare(`INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)`).run(soccerId, cuSofia);

test('upcoming expansion stops after eligible occurrences, without counting EXDATE or expired slots', () => {
  const events = expandRecurringEvents([{
    id: 1, start_datetime: '2090-01-01T09:00:00Z', recurrence_rule: 'FREQ=DAILY',
  }], '2090-01-01', '9999-12-31', new Map([[1, new Set(['2090-01-03'])]]), {
    maxOccurrencesPerSeries: 2,
    occurrenceFilter: (event) => event.start_datetime >= '2090-01-02T12:00:00Z',
  });
  nodeAssert.deepEqual(events.map((event) => event.start_datetime), [
    '2090-01-04T09:00:00Z', '2090-01-05T09:00:00Z',
  ]);
});

test('getUpcomingEvents reaches an old daily series and fills the limit after expired slots', () => {
  cdb.exec('SAVEPOINT old_upcoming');
  try {
    const id = insertEvent({
      title: 'Old daily series', start_datetime: '2080-01-01T09:00:00Z',
      recurrence_rule: 'FREQ=DAILY', created_by: cuTheo,
    });
    cdb.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(id, cuTheo);
    cdb.prepare('INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)')
      .run(id, '2090-01-02');
    const events = getUpcomingEvents(cdb, {
      userId: cuTheo, assignedTo: cuTheo, limit: 2, windowDays: null,
      now: new Date('2090-01-01T12:00:00Z'),
    });
    nodeAssert.deepEqual(events.map((event) => event.start_datetime), [
      '2090-01-03T09:00:00Z', '2090-01-04T09:00:00Z',
    ]);
  } finally {
    cdb.exec('ROLLBACK TO old_upcoming; RELEASE old_upcoming');
  }
});

test('getUpcomingEvents limits by effective instant after merging moved occurrences and filters', () => {
  cdb.exec('SAVEPOINT limited_upcoming');
  try {
    const series = insertEvent({
      title: 'Late UTC series', start_datetime: '2090-01-01T11:00:00Z',
      recurrence_rule: 'FREQ=DAILY', created_by: cuTheo,
    });
    const moved = insertEvent({
      title: 'Moved earlier', start_datetime: '2090-01-01T12:00:00+02:00',
      recurrence_parent_id: series, recurrence_id: '2090-01-03',
      overridden_fields: '["title","start_datetime"]', created_by: cuTheo,
    });
    cdb.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(series, cuTheo);
    const birthday = insertEvent({
      title: 'Birthday before everything', start_datetime: '2090-01-01T08:00:00Z',
      recurrence_rule: 'FREQ=YEARLY', created_by: cuTheo,
    });
    cdb.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)').run(birthday, cuTheo);
    cdb.prepare('INSERT INTO birthdays (name, birth_date, calendar_event_id, created_by) VALUES (?, ?, ?, ?)')
      .run('Birthday fixture', '2000-01-01', birthday, cuTheo);
    insertEvent({
      title: 'Unassigned before everything', start_datetime: '2090-01-01T07:00:00Z',
      recurrence_rule: 'FREQ=DAILY', created_by: cuTheo,
    });
    const events = getUpcomingEvents(cdb, {
      userId: cuTheo, assignedTo: cuTheo, includeBirthdays: false,
      limit: 2, now: new Date('2090-01-01T06:00:00Z'),
    });
    nodeAssert.deepEqual(events.map((event) => Number(event.id)), [Number(moved), Number(series)]);
  } finally {
    cdb.exec('ROLLBACK TO limited_upcoming; RELEASE limited_upcoming');
  }
});

test('getUpcomingEvents: wiederkehrender Termin mit Vergangenheits-Start erscheint (Issue #224)', () => {
  const events = getUpcomingEvents(cdb, { userId: cuTheo, limit: 10 });
  const sofia = events.find((e) => e.title === 'Sofia Field Trip');
  assert(sofia, 'Wiederkehrender "Sofia Field Trip" muss in den anstehenden Terminen erscheinen');
  assert(sofia.start_datetime >= new Date().toISOString(), 'Die expandierte Instanz liegt in der Zukunft');
  assert(sofia.id === recurId, 'Behält die Original-Event-ID der Serie');
});

test('calendarEventRoute: Dashboard-Link enthält die expandierte Instanz-Datumskomponente', async () => {
  const { __test: dashboardHelpers } = await import('../public/pages/dashboard/index.ts');
  const events = getUpcomingEvents(cdb, { userId: cuTheo, limit: 10 });
  const sofia = events.find((e) => e.title === 'Sofia Field Trip');
  const route = dashboardHelpers.calendarEventRoute(sofia);
  const params = new URLSearchParams(route.split('?')[1]);
  assert(route.startsWith('/calendar?'), `Unerwartete Route: ${route}`);
  assert(params.get('open') === String(recurId), 'Route muss die Serien-ID öffnen');
  assert(params.get('date') === sofia.start_datetime.slice(0, 10),
    'Route muss auf die expandierte Dashboard-Instanz zeigen');
});

test('calendarEventRoute: ungültige oder fehlende Startdaten erzeugen keinen kaputten date-Parameter', async () => {
  const { __test: dashboardHelpers } = await import('../public/pages/dashboard/index.ts');
  const route = dashboardHelpers.calendarEventRoute(/** @type {OverviewEvent} */ ({ id: 123, start_datetime: 'not-a-date' }));
  const params = new URLSearchParams(route.split('?')[1]);
  assert(params.get('open') === '123', 'Event-ID bleibt erhalten');
  assert(params.has('date') === false, 'Ungültiges Datum darf nicht in die Kalender-Query');
  assert(dashboardHelpers.calendarEventRoute(null) === '/calendar', 'Ohne Event geht es zur Kalenderübersicht');
});

test('getUpcomingEvents: vergangene Einzeltermine erscheinen nicht', () => {
  const events = getUpcomingEvents(cdb, { userId: cuTheo, limit: 10 });
  assert(!events.find((e) => e.title === 'Past one-off'), 'Vergangener Einzeltermin darf nicht erscheinen');
  assert(!events.find((e) => e.title === 'Morning Meeting Today'), 'Vergangener Heute-Termin ohne fromToday nicht erscheinen');
});

test('getUpcomingEvents: fromToday=true zeigt heutige vergangene Termine (Issue #230)', () => {
  const events = getUpcomingEvents(cdb, { userId: cuTheo, limit: 10, fromToday: true });
  assert(events.find((e) => e.title === 'Morning Meeting Today'),
    'Heute-Morgen-Termin muss mit fromToday=true erscheinen');
  assert(!events.find((e) => e.title === 'Past one-off'),
    'Termin von gestern darf auch mit fromToday nicht erscheinen');
});

/* #1449: DAS FUENFER-LIMIT ZAEHLT NUR, WAS NOCH KOMMT. Gemessen im Issue: um
 * 19:28 lieferte die Abfrage fuenf laengst vorbeie Termine und liess den um
 * 21:00 fallen. Beendete Termine von heute kommen weiter mit (die Kachel zeigt
 * sie zurueckgetreten), aber AUSSERHALB des Deckels. Wanduhrzeit ohne Zone plus
 * ein `now` aus derselben lokalen Uhr: die Haushaltszone faellt hier auf die
 * Serverzone zurueck (keine sync_config), beide Seiten lesen also dieselbe. */
test('getUpcomingEvents: das Limit zaehlt nur Kommendes, Beendetes von heute kommt ausserhalb mit (#1449)', () => {
  cdb.exec('SAVEPOINT ended_today');
  try {
    // EIN TAG OHNE FIXTURE-TERMINE: die Wochenserie "Sofia Field Trip" beginnt
    // relativ zur echten Uhr und traf so jede Woche einen Tag lang genau diesen
    // Tag (samt Vortag, windowDays 1) - der Test war dann rot, ohne dass sich
    // am Code etwas geaendert hatte. Gesucht wird ab 2091-03-10 der erste Tag,
    // an dem ohne die eigenen Termine nichts ansteht.
    const eveningOf = (key) => {
      const [y, m, d] = key.split('-').map(Number);
      return new Date(y, m - 1, d, 19, 28);
    };
    const nothingDue = (key) => getUpcomingEvents(cdb, {
      userId: cuTheo, limit: 20, fromToday: true, windowDays: 1, now: eveningOf(key), keepEndedToday: 20,
    }).length === 0;
    let day = '2091-03-10';
    for (let tries = 0; !nothingDue(day); tries++) {
      nodeAssert.ok(tries < 14, 'in zwei Wochen ab 2091-03-10 muss ein Tag ohne Fixture-Termine liegen');
      const next = eveningOf(day);
      next.setDate(next.getDate() + 1);
      day = localDateKey(next);
    }
    const ended = ['06:00', '07:00', '08:00', '09:00', '10:00'].map((time, index) => insertEvent({
      title: `Vorbei ${index + 1}`, start_datetime: `${day}T${time}:00`,
      end_datetime: `${day}T${time.slice(0, 2)}:30:00`, created_by: cuTheo,
    }));
    const running = insertEvent({
      title: 'Laeuft noch', start_datetime: `${day}T19:00:00`, end_datetime: `${day}T20:00:00`, created_by: cuTheo,
    });
    const evening = insertEvent({ title: 'Abendtermin', start_datetime: `${day}T21:00:00`, created_by: cuTheo });
    const allDay = insertEvent({ title: 'Ganztags', start_datetime: day, all_day: 1, created_by: cuTheo });
    const now = eveningOf(day);

    const plain = getUpcomingEvents(cdb, { userId: cuTheo, limit: 5, fromToday: true, windowDays: 1, now });
    nodeAssert.ok(!plain.some((e) => Number(e.id) === Number(evening)),
      'Vorbedingung: ohne die Option verdraengen die beendeten Termine den Abendtermin');

    const events = getUpcomingEvents(cdb, {
      userId: cuTheo, limit: 2, fromToday: true, windowDays: 1, now, keepEndedToday: 20,
    });
    const ids = events.map((e) => Number(e.id));
    for (const id of ended) nodeAssert.ok(ids.includes(Number(id)), 'beendete Termine von heute bleiben dabei');
    // Der Deckel von 2 gilt dem, was noch kommt: der laufende Termin zaehlt
    // als kommend, der ganztaegige endet nie am eigenen Tag - beide passen,
    // der Abendtermin ist der dritte und faellt heraus.
    nodeAssert.ok(ids.includes(Number(running)), 'ein laufender Termin zaehlt als kommend');
    nodeAssert.ok(ids.includes(Number(allDay)), 'ein Ganztagstermin endet nicht an seinem eigenen Tag');
    nodeAssert.equal(events.length, ended.length + 2, 'das Limit zaehlt nur die zwei kommenden');
    nodeAssert.ok(!ids.includes(Number(evening)), 'der dritte kommende faellt unter den Deckel');

    const five = getUpcomingEvents(cdb, {
      userId: cuTheo, limit: 5, fromToday: true, windowDays: 1, now, keepEndedToday: 20,
    });
    nodeAssert.ok(five.some((e) => Number(e.id) === Number(evening)),
      'mit Fuenfer-Deckel steht der Abendtermin wieder drin (Abnahme aus #1449)');
  } finally {
    cdb.exec('ROLLBACK TO ended_today; RELEASE ended_today');
  }
});

test('getUpcomingEvents: zukünftige Termine sortiert und auf limit begrenzt', () => {
  const events = getUpcomingEvents(cdb, { userId: cuTheo, limit: 10 });
  assert(events.find((e) => e.title === 'Theodore Soccer Game'), 'Zukünftiger Einzeltermin erscheint');
  for (let i = 1; i < events.length; i++) {
    assert(events[i - 1].start_datetime <= events[i].start_datetime, 'Aufsteigend nach Startzeit sortiert');
  }
  const limited = getUpcomingEvents(cdb, { userId: cuTheo, limit: 1 });
  assert(limited.length === 1, `limit=1 liefert genau 1 Event, erhalten ${limited.length}`);
});

test('getUpcomingEvents: assigned_users_json enthält avatar_data (Issue #284)', () => {
  const events = getUpcomingEvents(cdb, { userId: cuTheo, limit: 10 });
  const soccer = events.find((e) => e.title === 'Theodore Soccer Game');
  assert(soccer, 'Theodore Soccer Game muss erscheinen');
  assert('assigned_users_json' in soccer, 'assigned_users_json muss im rohen Event enthalten sein');
  const users = JSON.parse(soccer.assigned_users_json);
  assert(Array.isArray(users) && users.length === 2,
    `Erwartet 2 zugewiesene User, erhalten ${users.length}`);
  assert(users.every((u) => 'avatar_data' in u),
    'Jeder User im assigned_users_json muss avatar_data enthalten');
  const theo  = users.find((u) => u.display_name === 'Theodore');
  const sofia = users.find((u) => u.display_name === 'Sofia');
  assert(theo,  'Theodore muss in assigned_users sein');
  assert(sofia, 'Sofia muss in assigned_users sein');
});

test('getUpcomingEvents: Event ohne Assignments hat leeres assigned_users_json Array (Issue #284)', () => {
  // Morning Meeting Today wurde ohne event_assignments eingefügt.
  const mornEvents = getUpcomingEvents(cdb, { userId: cuTheo, limit: 10, fromToday: true });
  const mm = mornEvents.find((e) => e.title === 'Morning Meeting Today');
  assert(mm, 'Morning Meeting Today mit fromToday=true vorhanden');
  const users = JSON.parse(mm.assigned_users_json ?? '[]');
  assert(Array.isArray(users) && users.length === 0,
    'Event ohne Zuweisung hat leeres assigned_users_json Array');
});

test('getUpcomingEvents resolves a moved linked occurrence with inherited projections and owners', () => {
  const dateKey = (days) => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return localDateKey(date);
  };
  const originalDate = dateKey(4);
  const movedDate = dateKey(7);
  const masterId = Number(insertEvent({
    title: 'Upcoming master',
    description: 'Current upcoming description',
    start_datetime: `${originalDate}T09:00:00`,
    end_datetime: `${originalDate}T10:00:00`,
    recurrence_rule: 'FREQ=DAILY;COUNT=4',
    assigned_to: cuTheo,
    created_by: cuTheo,
  }));
  cdb.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)')
    .run(masterId, cuTheo);
  const childId = Number(insertEvent({
    title: 'Upcoming linked override',
    description: 'Stale upcoming description',
    start_datetime: `${movedDate}T11:00:00`,
    end_datetime: `${movedDate}T12:00:00`,
    assigned_to: cuSofia,
    created_by: cuTheo,
    visibility: 'assignees',
    recurrence_parent_id: masterId,
    recurrence_id: originalDate,
    overridden_fields: '["title","start_datetime","end_datetime","assignments","visibility","attachment","reminders"]',
  }));
  cdb.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)')
    .run(childId, cuSofia);
  cdb.prepare(`
    INSERT INTO calendar_event_exceptions (event_id, exception_date)
    VALUES (?, ?)
  `).run(masterId, originalDate);

  const events = getUpcomingEvents(cdb, {
    userId: cuSofia,
    limit: 20,
    fromToday: true,
  });
  const linked = events.find((event) => Number(event.id) === childId);

  assert(linked, 'the moved linked occurrence must be loaded by displayed date');
  assert(linked.description === 'Current upcoming description', 'unmarked description must inherit');
  assert(linked.start_datetime === `${movedDate}T11:00:00`, 'moved start must stay resolved');
  assert(linked.series_id === masterId, 'series identity must point to the master');
  assert(linked.recurrence_id === originalDate, 'recurrence identity must stay on the original slot');
  assert(linked.assignment_owner_id === childId, 'assignment owner must stay on the child');
  assert(linked.attachment_owner_id === childId, 'attachment owner must stay on the child');
  assert(linked.reminder_owner_id === childId, 'reminder owner must stay on the child');
  assert(!events.some((event) => Number(event.id) === masterId
    && event.recurrence_identity === originalDate), 'the original EXDATE slot must stay suppressed');
});

test('getUpcomingEvents liest keine großen attachment_data-Bodies', () => {
  const eventId = insertEvent({
    title: 'Upcoming large attachment',
    start_datetime: isoIn(5 * DAY),
    created_by: cuTheo,
    attachment_data: 'A'.repeat(1024 * 1024),
  });
  const originalPrepare = cdb.prepare.bind(cdb);
  const statements = [];
  cdb.prepare = (sql) => {
    statements.push(String(sql));
    return originalPrepare(sql);
  };
  let events;
  try {
    events = getUpcomingEvents(cdb, { userId: cuTheo, limit: 100 });
  } finally {
    delete cdb.prepare;
  }

  assert(events.some((event) => Number(event.id) === Number(eventId)), 'Termin fehlt');
  const calendarReads = statements.filter((sql) => /\b(?:FROM|JOIN)\s+calendar_events\b/i.test(sql));
  assert(calendarReads.length > 0, 'keine Kalenderabfrage aufgezeichnet');
  assert(calendarReads.every((sql) => !/\be\.\*|\battachment_data\b/i.test(sql)),
    `Attachment-Body in kompakter Kalenderabfrage: ${calendarReads.join('\n---\n')}`);
});

test('getUpcomingEvents: private ICS-Termine fremder User werden ausgeblendet', () => {
  const sub = cdb.prepare(`INSERT INTO ics_subscriptions (name, url, shared, created_by) VALUES ('Privat', 'https://feed.test/privat.ics', 0, ?)`)
    .run(cuSofia).lastInsertRowid;
  insertEvent({
    title: 'Sofias privater ICS-Termin',
    start_datetime: isoIn(2 * DAY),
    external_source: 'ics',
    subscription_id: sub,
    created_by: cuSofia,
  });
  const events = getUpcomingEvents(cdb, { userId: cuTheo, limit: 20 });
  assert(!events.find((e) => e.title === 'Sofias privater ICS-Termin'),
    'Privates ICS-Abo eines anderen Users darf nicht erscheinen');
  const ownerEvents = getUpcomingEvents(cdb, { userId: cuSofia, limit: 20 });
  assert(ownerEvents.find((e) => e.title === 'Sofias privater ICS-Termin'),
    'Eigentümer sieht seinen privaten ICS-Termin');
});

// --------------------------------------------------------
// Bug #360: Geburtstag mit reminder_offset='' darf nicht als Kalender-Event existieren
// --------------------------------------------------------
{
  const bdb = new DatabaseSync(':memory:');
  bdb.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL, avatar_color TEXT NOT NULL DEFAULT '#007AFF',
      avatar_data TEXT, avatar_key TEXT
    );
    CREATE TABLE calendar_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL, description TEXT,
      start_datetime TEXT NOT NULL, end_datetime TEXT,
      all_day INTEGER NOT NULL DEFAULT 0, location TEXT,
      color TEXT NOT NULL DEFAULT '#007AFF', icon TEXT NOT NULL DEFAULT 'calendar',
      assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE CASCADE,
      external_source TEXT NOT NULL DEFAULT 'local',
      recurrence_rule TEXT,
      subscription_id INTEGER,
      calendar_ref_id INTEGER,
      visibility TEXT NOT NULL DEFAULT 'all',
      -- Migration 246 (#1935): das Anlegen eines Geburtstagstermins setzt die Marke.
      series_authored INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE birthdays (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL, birth_date TEXT NOT NULL, notes TEXT,
      photo_data TEXT, created_by INTEGER REFERENCES users(id) ON DELETE CASCADE,
      calendar_event_id INTEGER REFERENCES calendar_events(id) ON DELETE SET NULL,
      name_day TEXT,
      name_day_calendar_event_id INTEGER REFERENCES calendar_events(id) ON DELETE SET NULL,
      reminder_offset TEXT, reminder_custom_amount TEXT, reminder_custom_unit TEXT,
      updated_at TEXT
    );
    CREATE TABLE event_assignments (
      event_id INTEGER NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
      user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (event_id, user_id)
    );
    CREATE TABLE birthday_people (
      birthday_id INTEGER NOT NULL REFERENCES birthdays(id) ON DELETE CASCADE,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (birthday_id, user_id)
    );
    CREATE TABLE ics_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL, color TEXT, shared INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE TABLE reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL, entity_id INTEGER NOT NULL,
      remind_at TEXT NOT NULL,
      created_by INTEGER REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
    );
  `);
  const bUserId = bdb.prepare(
    `INSERT INTO users (username, display_name, password_hash, avatar_color) VALUES ('bert', 'Bert', 'x', '#ff0')`
  ).run().lastInsertRowid;

  test('syncBirthdayArtifacts: reminder_offset="" → kein calendar_event_id (Issue #360)', () => {
    const bdId = bdb.prepare(
      `INSERT INTO birthdays (name, birth_date, created_by, reminder_offset) VALUES ('Max', '1990-05-10', ?, '')`
    ).run(bUserId).lastInsertRowid;
    const bd = bdb.prepare('SELECT * FROM birthdays WHERE id = ?').get(bdId);
    syncBirthdayArtifacts(bdb, bd);
    const updated = bdb.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(bdId);
    assert(updated.calendar_event_id === null, 'Geburtstag ohne Benachrichtigung darf kein Kalender-Event haben');
    const evCount = bdb.prepare('SELECT COUNT(*) AS n FROM calendar_events').get().n;
    assert(evCount === 0, 'Keine Kalender-Events in der DB erwartet');
  });

  test('syncBirthdayArtifacts: vorhandenes Event wird bei reminder_offset="" gelöscht (Issue #360)', () => {
    const evId = bdb.prepare(
      `INSERT INTO calendar_events (title, start_datetime, all_day, created_by) VALUES ('Geburtstag Hans', '1985-03-15', 1, ?)`
    ).run(bUserId).lastInsertRowid;
    const bdId = bdb.prepare(
      `INSERT INTO birthdays (name, birth_date, created_by, calendar_event_id, reminder_offset) VALUES ('Hans', '1985-03-15', ?, ?, '')`
    ).run(bUserId, evId).lastInsertRowid;
    const bd = bdb.prepare('SELECT * FROM birthdays WHERE id = ?').get(bdId);
    syncBirthdayArtifacts(bdb, bd);
    const ev = bdb.prepare('SELECT * FROM calendar_events WHERE id = ?').get(evId);
    assert(!ev, 'Vorhandenes Kalender-Event muss gelöscht worden sein');
    const updated = bdb.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(bdId);
    assert(updated.calendar_event_id === null, 'calendar_event_id in birthdays muss NULL sein');
  });

  test('syncBirthdayArtifacts: reminder_offset gesetzt → Kalender-Event wird angelegt (Issue #360)', () => {
    const bdId = bdb.prepare(
      `INSERT INTO birthdays (name, birth_date, created_by, reminder_offset) VALUES ('Lisa', '1992-07-20', ?, '1440')`
    ).run(bUserId).lastInsertRowid;
    const bd = bdb.prepare('SELECT * FROM birthdays WHERE id = ?').get(bdId);
    syncBirthdayArtifacts(bdb, bd);
    const updated = bdb.prepare('SELECT calendar_event_id FROM birthdays WHERE id = ?').get(bdId);
    assert(updated.calendar_event_id !== null, 'Geburtstag mit Erinnerung muss ein Kalender-Event haben');
    const ev = bdb.prepare('SELECT * FROM calendar_events WHERE id = ?').get(updated.calendar_event_id);
    assert(ev, 'Kalender-Event muss existieren');
    assert(ev.all_day === 1, 'Geburtstags-Event muss ganztägig sein');
  });
}

// --------------------------------------------------------
// Bug-Fixes: ganztägige Termine + Geburtstags-Filterung
// --------------------------------------------------------
test('getUpcomingEvents: ganztägiger Termin heute erscheint mit fromToday=true (Issue #360)', () => {
  const todayDate = localDateKey();
  insertEvent({
    title: 'Ganztägiger Termin heute',
    start_datetime: todayDate, // kein T-Teil – genau das war das Problem
    all_day: 1,
    created_by: cuTheo,
  });
  const events = getUpcomingEvents(cdb, { userId: cuTheo, limit: 20, fromToday: true });
  assert(events.find((e) => e.title === 'Ganztägiger Termin heute'),
    'Heutiger ganztägiger Termin muss im Dashboard erscheinen (start_datetime ohne Zeit-Teil)');
});

test('getUpcomingEvents: ganztägiger Termin in der Zukunft erscheint (Issue #360)', () => {
  const futureDate = localDateKey(new Date(Date.now() + 3 * DAY));
  insertEvent({
    title: 'Ganztägiger Zukunfts-Termin',
    start_datetime: futureDate,
    all_day: 1,
    created_by: cuTheo,
  });
  const events = getUpcomingEvents(cdb, { userId: cuTheo, limit: 20, fromToday: true });
  assert(events.find((e) => e.title === 'Ganztägiger Zukunfts-Termin'),
    'Zukünftiger ganztägiger Termin muss im Dashboard erscheinen');
});

// --------------------------------------------------------
// Tests: maybeUpdateAutoLocation (Per-User-Wetter-Standort)
// --------------------------------------------------------
test('maybeUpdateAutoLocation writes weather_user and ignores role', async () => {
  const { maybeUpdateAutoLocation } = await import('../public/pages/dashboard/index.ts');
  const calls = [];
  const geolocation = /** @type {Geolocation} */ (/** @type {unknown} */ ({
    getCurrentPosition: (resolve) => resolve({ coords: { latitude: 52.5200, longitude: 13.4100 } }),
  }));
  const ok = await maybeUpdateAutoLocation({
    autoLocateEnabled: true,
    geolocation,
    putPreferences: (body) => { calls.push(body); return Promise.resolve(); },
  });
  nodeAssert.equal(ok, true);
  nodeAssert.equal(calls.length, 1);
  nodeAssert.deepEqual(calls[0], { weather_user: { lat: '52.5200', lon: '13.4100', city: null } });
});

test('maybeUpdateAutoLocation skips when disabled', async () => {
  const { maybeUpdateAutoLocation } = await import('../public/pages/dashboard/index.ts');
  const ok = await maybeUpdateAutoLocation({
    autoLocateEnabled: false,
    geolocation: /** @type {Geolocation} */ (/** @type {unknown} */ ({ getCurrentPosition: () => { throw new Error('should not be called'); } })),
    putPreferences: () => { throw new Error('should not be called'); },
  });
  nodeAssert.equal(ok, false);
});

// --------------------------------------------------------
// Wand-Modus (Block D)
// --------------------------------------------------------

/**
 * Programmzeilen für einen vollen Tag: N fällige Aufgaben mit Uhrzeit.
 * @param {number} count
 * @param {{ assignTo?: ((i: number) => { id: number, display_name: string, avatar_color: string }) | null, from?: number }} [options]
 */
function wallTasks(count, { assignTo = null, from = 8 } = {}) {
  const todayStr = toLocalDateKey(new Date());
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    title: `Aufgabe ${i + 1}`,
    due_date: todayStr,
    due_time: `${String(from + i).padStart(2, '0')}:00`,
    status: 'open',
    assigned_users: assignTo?.(i) ? [assignTo(i)] : [],
  }));
}

/** Der Wand-Modus rendert ohne DOM; `window.yuvomi` fragt er nur nach Modulen. */
async function withWallWindow(fn) {
  const prevWindow = global.window;
  global.window = { yuvomi: null };
  try {
    return await fn();
  } finally {
    global.window = prevWindow;
  }
}

test('Wand-Modus: die Programmzeilen sind reine Anzeige - kein Link, kein Button', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    const html = markupOf(__test.renderWallSurface(/** @type {WallData} */ ({ urgentTasks: /** @type {OverviewTask[]} */ (wallTasks(3)), users: [] }), null, {}));
    const list = html.slice(html.indexOf('wall-program__list'), html.indexOf('</ol>'));
    // Reichweite zuerst: ein Selektor, der nichts findet, meldet sonst
    // fehlerfrei „keine Verstöße".
    const rows = list.match(/class="wall-row /g) ?? [];
    nodeAssert.equal(rows.length, 3, 'drei Programmzeilen gelesen');
    nodeAssert.ok(!/<a\b|href=|data-route=|<button/.test(list),
      'eine Zeile im Wand-Modus navigiert nicht und öffnet kein Modal');
    // Der EINE Bedienpunkt der Fläche liegt außerhalb der Liste.
    nodeAssert.match(html, /id="wall-exit"/, 'der Ausstieg ist da');
  });
});

test('Wand-Modus: der Ausstieg steht in JEDEM Zustand im DOM', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    const states = {
      laden:  markupOf(__test.renderWallSurface(null, null, { loading: true })),
      fehler: markupOf(__test.renderWallSurface(null, null, { failed: true })),
      normal: markupOf(__test.renderWallSurface(/** @type {WallData} */ ({ urgentTasks: /** @type {OverviewTask[]} */ (wallTasks(1)), users: [] }), null, {})),
      leer:   markupOf(__test.renderWallSurface({ urgentTasks: [], upcomingEvents: [], users: [] }, null, {})),
    };
    const ohne = Object.entries(states).filter(([, html]) => !/id="wall-exit"/.test(html)).map(([k]) => k);
    nodeAssert.equal(Object.keys(states).length, 4, 'vier Zustände geprüft');
    nodeAssert.deepEqual(ohne, [], 'ein unsichtbarer Ausstieg wäre eine Falle');
  });
});

test('Wand-Modus: Einstieg und Ausstieg sind Gegenstücke auf derselben Seite (#915)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    // Der Modus wurde nur unter Einstellungen -> Persönlich -> Darstellung
    // eingeschaltet und hier verlassen: man ging dort hinaus, wo man nicht
    // hineinkam. Geprüft wird deshalb das PAAR, nicht der neue Knopf allein -
    // verschwindet eine der beiden Hälften, ist die Einbahnstraße zurück.
    const uebersicht = markupOf(__test.renderDashboardOverview(/** @type {DashboardUser} */ ({ display_name: 'Ulas' }), false));
    const wand = markupOf(__test.renderWallSurface(/** @type {WallData} */ ({ urgentTasks: /** @type {OverviewTask[]} */ (wallTasks(1)), users: [] }), null, {}));

    nodeAssert.match(uebersicht, /id="dashboard-wall-enter"/, 'die Übersicht trägt den Einstieg');
    nodeAssert.match(wand, /id="wall-exit"/, 'die Wand trägt den Ausstieg');

    // Und er sitzt in der Werkzeugzeile, nicht irgendwo: ein Knopf ausserhalb
    // wäre nicht das Gegenstück zum Ausstieg, sondern ein zweiter Ort.
    const tools = uebersicht.slice(uebersicht.indexOf('dashboard-overview__tools'));
    nodeAssert.match(tools, /id="dashboard-wall-enter"/, 'in der Werkzeugzeile der Übersicht');
  });
});

test('Wand-Modus: der Einstieg fällt im Anpassen-Modus weg', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    // Dort geht es um die Anordnung der Kacheln; ein Moduswechsel mittendrin
    // würfe eine ungespeicherte Bearbeitung weg.
    const editing = markupOf(__test.renderDashboardOverview(/** @type {DashboardUser} */ ({ display_name: 'Ulas' }), true));
    nodeAssert.ok(!/id="dashboard-wall-enter"/.test(editing), 'kein Einstieg im Anpassen-Modus');
    nodeAssert.match(editing, /id="dashboard-customize-save"/, 'Reichweite: es IST der Anpassen-Modus');
  });
});

test('Wand-Modus: der Fehlerzustand trägt keinen Retry-Knopf, aber die Uhr', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    const html = markupOf(__test.renderWallSurface(null, null, { failed: true }));
    nodeAssert.match(html, /wall__error-title/, 'der Fehler spricht als eigener Zustand');
    // Am Wandtablet drückt niemand „erneut versuchen" - geheilt wird von selbst.
    nodeAssert.ok(!/dashboard-retry|widget-retry/.test(html), 'kein Retry-Knopf auf zwei Metern');
    nodeAssert.match(html, /clock-widget--wall/, 'die Uhr bleibt: sie braucht kein Netz');
  });
});

/* SPERRZONEN FUER MELDUNGEN (#1917). Der Hinweis beim Einschalten lag bis rund
 * 834px Breite acht Sekunden auf der Uhr. Die Toast-Lage weicht jetzt allem,
 * was ihr Attribut traegt - hier steht, DASS die Wand es setzt: an den beiden
 * Zeilen der Uhr (nicht an ihrem Rahmen, der so breit ist wie die Flaeche) und
 * am Fuss. Der Name kommt aus dem Modul, das ihn liest, nicht aus dem Test. */
test('Wand-Modus: Uhrzeit, Datum und Fuss sind Sperrzonen der Toast-Lage, die Kachel-Uhr nicht (#1917)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const { KEEPOUT_SELECTOR } = await import('../public/utils/toast-placement.ts');
  const attr = KEEPOUT_SELECTOR.replace(/^\[|\]$/g, '');
  nodeAssert.match(attr, /^data-[\w-]+$/, 'Reichweite: die Lage liest ein Attribut');
  await withWallWindow(() => {
    for (const options of [{}, { failed: true }, { loading: true }]) {
      const html = markupOf(__test.renderWallSurface(/** @type {WallData} */ ({ urgentTasks: /** @type {OverviewTask[]} */ (wallTasks(1)), users: [] }), null, options));
      const marked = [...html.matchAll(/<(\w+)\b[^>]*>/g)].map((m) => m[0])
        .filter((tag) => new RegExp(`\\s${attr}(?=[\\s>])`).test(tag))
        .map((tag) => tag.match(/class="([^"]+)"/)?.[1] ?? '');
      nodeAssert.deepEqual(marked.sort(), ['clock-widget__date', 'clock-widget__time', 'wall__foot'],
        `in jedem Zustand der Wand (${JSON.stringify(options)})`);
    }
    // Ausserhalb der Wand steht die Uhr als Kachel im Raster; dort laege eine
    // Sperrzone mitten im Inhalt und bewegte jede Meldung der Uebersicht.
    const tile = markupOf(__test.renderDashboardLayout([{ id: 'clock', visible: true, size: '1x1' }], {}, null, 'EUR'));
    nodeAssert.match(tile, /id="clock-widget-time"/, 'Reichweite: die Uhr steht als Kachel im Raster');
    nodeAssert.ok(!tile.includes(attr), 'die Kachel-Uhr traegt keine Sperrzone');
  });
});

/* EIN LAUFENDER TIMER NIMMT EINE ZEILE (Integration 2026-09-23, Browser-Abnahme
 * bei 1280x800). Der Deckel von vier Zeilen ist fuer eine Flaeche OHNE die
 * Timer-Anzeige gerechnet; die Anzeige kostet 64px plus Abstand, und an einem
 * vollen Tag schob sie Fuss samt „Timer abbrechen" und Ausstieg auf 808-856px -
 * unter den Bildrand einer Flaeche, die nicht scrollt. Solange der Timer steht,
 * zeigt das Programm eine Zeile weniger, und „+N weitere" zaehlt sie mit. */
test('Wand-Modus: ein laufender Timer nimmt dem Programm eine Zeile', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const { startWallTimer, clearWallTimer } = await import('../public/components/wall-timer.ts');
  const store = new Map();
  const prev = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
  });
  try {
    await withWallWindow(() => {
      const data = /** @type {WallData} */ ({ urgentTasks: /** @type {OverviewTask[]} */ (wallTasks(9)), users: [] });
      const rows = (html) => (html.match(/class="wall-row /g) ?? []).length;
      nodeAssert.equal(rows(markupOf(__test.renderWallSurface(data, null, {}))), __test.WALL_ROW_CAP, 'Vorbedingung: ohne Timer der volle Deckel');
      startWallTimer(5);
      const running = markupOf(__test.renderWallSurface(data, null, {}));
      nodeAssert.match(running, /wall__timer-value/, 'Vorbedingung: die Timer-Anzeige steht');
      nodeAssert.equal(rows(running), __test.WALL_ROW_CAP - 1, 'mit laufendem Timer eine Zeile weniger');
      clearWallTimer();
      nodeAssert.equal(rows(markupOf(__test.renderWallSurface(data, null, {}))), __test.WALL_ROW_CAP, 'nach dem Timer wieder der volle Deckel');
    });
  } finally {
    if (prev) Object.defineProperty(globalThis, 'localStorage', prev);
    else delete globalThis.localStorage;
  }
});

test('Wand-Modus: der Deckel greift, und der Überlauf sagt die Wahrheit', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    const data = /** @type {WallData} */ ({ urgentTasks: /** @type {OverviewTask[]} */ (wallTasks(9)), users: [] });
    const html = markupOf(__test.renderWallSurface(data, null, {}));
    const rows = html.match(/class="wall-row /g) ?? [];
    nodeAssert.ok(rows.length > 0, 'Reichweite: Zeilen wurden überhaupt gelesen');
    nodeAssert.equal(rows.length, __test.WALL_ROW_CAP, 'der Wand-Deckel greift');
    nodeAssert.ok(__test.WALL_ROW_CAP < __test.PROGRAM_ROW_CAP,
      'die Wand zeigt weniger Zeilen als das Cockpit - sie muss ohne Scrollen passen');
    nodeAssert.match(html, /wall-program__foot/, 'der Überlauf spricht als Fußzeile');

    // Die Zahl zählt gegen ALLE Zeilen des Tages, nicht gegen die gezeigten.
    // Am Modell geprüft und nicht am Text: `t()` ist in dieser Suite nicht
    // initialisiert und gäbe den Schlüssel zurück - eine Zusicherung über den
    // gerenderten Satz wäre eine über den Schlüsselnamen.
    const model = __test.buildTodayCockpitModel(data, [], { cap: __test.WALL_ROW_CAP });
    nodeAssert.equal(model.allRows.length, 9, 'das Modell kennt den ganzen Tag');
    nodeAssert.equal(model.overflow, 9 - __test.WALL_ROW_CAP, 'der Überlauf nennt die echte Restzahl');
  });
});

test('Wand-Modus: „Wer heute dran ist" zählt den ganzen Tag, nicht nur die sichtbaren Zeilen', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    // Mia hat GENAU EINEN Termin, und der liegt hinter dem Deckel. Zählte der
    // Abschnitt nur die gezeigten Zeilen, verschwände sie aus der Antwort.
    //
    // EIN TERMIN, KEINE AUFGABE, und ohne `wallTasks` für sie: seit #1817
    // kommen die Aufgaben einer Person aus `wallTasks`, und mit einem Eintrag
    // dort stünde Mia ohnehin da - gleich, welche Zeilen die Schleife liest.
    const spaet = { id: 42, display_name: 'Mia Muster', avatar_color: '#CE2A63' };
    const day = '2031-05-06';
    const events = Array.from({ length: 8 }, (_, i) => ({
      id: i + 1,
      title: `Termin ${i + 1}`,
      start_datetime: `${day}T${String(8 + i).padStart(2, '0')}:00`,
      end_datetime: `${day}T${String(8 + i).padStart(2, '0')}:30`,
      all_day: 0,
      assigned_users: i === 7 ? [spaet] : [],
    }));
    const html = markupOf(__test.renderWallSurface({ upcomingEvents: /** @type {OverviewEvent[]} */ (events), urgentTasks: [], users: /** @type {OverviewMember[]} */ ([spaet]) }, null, { now: new Date(`${day}T06:00:00`) }));
    // Nur das Programm zaehlt fuer die Vorbedingung: unter Mias Gesicht steht
    // der Termin seit R23 beim Namen (die Zahl ist die Liste).
    nodeAssert.ok(!html.split('wall__who')[0].includes('Termin 8'), 'Vorbedingung: Mias Termin steht NICHT unter den gezeigten Zeilen');
    nodeAssert.match(html, /wall-who__member/, 'Reichweite: der Abschnitt wurde gebaut');
    nodeAssert.match(html, /Mia/, 'wer hinter dem Deckel steht, steht trotzdem in der Antwort');
    nodeAssert.match(html, /wall-who__count/, 'die Zahl beantwortet „wie viel"');
  });
});

test('Wand-Modus: „Wer heute dran ist" entfällt im Solo-Haushalt', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const { setHouseholdSize, clearHouseholdSize } = await import('../public/utils/household.ts');
  const prevDocument = global.document;
  global.document = { documentElement: { classList: { toggle() {}, add() {}, remove() {} } } };
  try {
    await withWallWindow(() => {
      const alleine = { id: 1, display_name: 'Miriam Solo', avatar_color: '#6C3AED' };
      const data = /** @type {WallData} */ ({ urgentTasks: wallTasks(2, { assignTo: () => alleine }), users: [alleine] });

      setHouseholdSize(2);
      nodeAssert.match(markupOf(__test.renderWallSurface(data, null, {})), /wall-who__member/,
        'Reichweite: im Mehrpersonen-Haushalt steht der Abschnitt da');

      setHouseholdSize(1);
      nodeAssert.ok(!/wall__who/.test(markupOf(__test.renderWallSurface(data, null, {}))),
        'was nur eine sinnvolle Belegung hat, wird nicht gezeigt');
    });
  } finally {
    clearHouseholdSize();
    global.document = prevDocument;
  }
});

test('Wand-Modus: leerer Tag spricht, statt zu verschwinden', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    const html = markupOf(__test.renderWallSurface({ urgentTasks: [], upcomingEvents: [], users: [] }, null, {}));
    // Eine leere Fläche liest sich aus zwei Metern wie ein Defekt.
    nodeAssert.match(html, /wall-row--state/, 'der leere Tag bekommt seine eigene Zeile');
  });
});

test('Wand-Modus und Cockpit erzählen denselben Tag (ein Modell, zwei Formen)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    const data = /** @type {WallData} */ ({ urgentTasks: /** @type {OverviewTask[]} */ (wallTasks(3)), users: [] });
    const titles = (html) => (html.match(/Aufgabe \d+/g) ?? []);
    const wand = titles(markupOf(__test.renderWallSurface(data, null, {})));
    const cockpit = titles(markupOf(__test.renderTodayCockpit(data, [])));
    nodeAssert.equal(wand.length, 3, 'Reichweite: die Wand hat drei Zeilen gelesen');
    nodeAssert.deepEqual(wand, cockpit.slice(0, wand.length),
      'dieselben Zeilen in derselben Reihenfolge - keine zweite Wahrheit');
  });
});

test('Wand-Modus: das Nachtfenster läuft über Mitternacht (22:00 bis 06:00)', async () => {
  const { isWallNight, isWallRoute } = await import('../public/utils/wall-mode.ts');
  // Die Vorgabe der Nachtstunden; je Geraet waehlbar seit #2234 (test:screensaver-device).
  const { NIGHT_FROM_DEFAULT, NIGHT_TO_DEFAULT } = await import('../public/utils/night-hours.ts');
  const at = (h, m = 0) => new Date(2026, 7, 11, h, m);
  const probe = [
    [21, 59, false], [22, 0, true], [23, 30, true],
    [0, 15, true], [3, 0, true], [5, 59, true], [6, 0, false], [12, 0, false],
  ];
  const falsch = probe.filter(([h, m, soll]) => isWallNight(at(h, m)) !== soll)
    .map(([h, m]) => `${h}:${String(m).padStart(2, '0')}`);
  nodeAssert.equal(probe.length, 8, 'acht Uhrzeiten geprüft');
  nodeAssert.deepEqual(falsch, [], 'ODER statt UND - sonst reißt das Fenster um Mitternacht');
  nodeAssert.equal(NIGHT_FROM_DEFAULT, 22);
  nodeAssert.equal(NIGHT_TO_DEFAULT, 6);

  // Der Modus ist ein Zustand DES DASHBOARDS, keine eigene Route.
  nodeAssert.equal(isWallRoute('/'), true);
  nodeAssert.deepEqual(['/tasks', '/settings', '/calendar'].filter(isWallRoute), []);
});

/* #1453: NACH EINEM RELOAD IN DER NACHT BLIEB DIE WAND HELL.
 *
 * Drei Stellen fassen beim Laden die Wurzel an: theme-init.js setzt nachts
 * `data-wall-night` und erzwingt `data-theme="dark"`, die Router-Init stellt
 * das gespeicherte Theme wieder her („Automatisch" entfernt `data-theme`,
 * „Hell" setzt `light`), und `syncWallMode` las `wasNight` aus dem Attribut -
 * Nacht und schon Nacht, also kein Zweig, und die helle Flaeche blieb bis
 * 06:00. Nachgespielt wird die Reihenfolge mit einer Stub-Wurzel: theme-init
 * als echtes Skript, die Router-Init als ihre Drei-Wege-Logik (router.ts,
 * Initialisierung), dann der echte `syncWallMode` samt Minutentakt.
 */
test('Wand-Modus: nach einem Reload in der Nacht ist die Wand dunkel (#1453)', async () => {
  const wall = await import('../public/utils/wall-mode.ts');
  const { registerTheme } = await import('../public/shell/theme.ts');
  const tz = await import('/shared/timezone.ts');
  const themeInit = readFileSync(new URL('../public/theme-init.js', import.meta.url), 'utf8');

  function makeStorage(entries) {
    const map = new Map(Object.entries(entries));
    return {
      get length() { return map.size; },
      key: (i) => [...map.keys()][i] ?? null,
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: (k) => { map.delete(k); },
    };
  }
  function makeRoot() {
    const attrs = new Map();
    return {
      attrs,
      setAttribute: (k, v) => { attrs.set(k, String(v)); },
      getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
      removeAttribute: (k) => { attrs.delete(k); },
      hasAttribute: (k) => attrs.has(k),
      toggleAttribute: (k, force) => {
        const on = force === undefined ? !attrs.has(k) : Boolean(force);
        if (on) attrs.set(k, ''); else attrs.delete(k);
        return on;
      },
    };
  }
  const RealDate = Date;
  function atInstant(iso, fn) {
    const fixed = RealDate.parse(iso);
    class FixedDate extends RealDate {
      constructor(...args) { if (args.length === 0) super(fixed); else super(...args); }
      static now() { return fixed; }
    }
    globalThis.Date = FixedDate;
    try { return fn(); } finally { globalThis.Date = RealDate; }
  }

  // Die Nacht: 23:00 in Berlin (Haushalt). theme-init fragt seit #2234
  // dieselbe Uhr wie syncWallMode (die Haushaltszone, /night-hours.js), also
  // steht sein `new Date()` auf demselben Zeitpunkt - alle drei Stellen sehen
  // dieselbe Nacht.
  const NIGHT = '2026-09-23T21:00:00Z';
  const MORNING = '2026-09-24T04:00:00Z'; // 06:00 in Berlin
  const nightAt = RealDate.parse(NIGHT);
  const deviceNight = class extends RealDate {
    constructor(...args) { if (args.length === 0) super(nightAt); else super(...args); }
  };

  const results = [];
  for (const stored of [null, 'light', 'dark']) {
    let statusBar = 0;
    const root = makeRoot();
    const storage = makeStorage({ 'yuvomi-wall-mode': '1', ...(stored ? { 'yuvomi-theme': stored } : {}) });
    // `localStorage` per Deskriptor tauschen, nicht per Zuweisung: Node fuehrt
    // es als Accessor ohne Setter (ab Node 25 eingebaut), eine Zuweisung wirft
    // im Modul-Code - und zwar VOR dem try, sodass document/location/window des
    // Stubs fuer die Nachbarfaelle stehen blieben (der Solo-Fall fiel mit).
    const prev = { document: globalThis.document, location: globalThis.location, window: globalThis.window };
    const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    try {
      globalThis.document = /** @type {Document} */ (/** @type {unknown} */ ({ documentElement: root, querySelectorAll: () => [] }));
      Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
      globalThis.location = /** @type {Location} */ (/** @type {unknown} */ ({ pathname: '/' }));
      globalThis.window = /** @type {Window & typeof globalThis} */ (/** @type {unknown} */ ({}));
      registerTheme(/** @type {any} */ ({ restoreThemeColor: () => { statusBar += 1; } }));
      tz.setDisplayTimeZone('Europe/Berlin');
      // 1. theme-init.js, das echte Skript
      new Function('localStorage', 'sessionStorage', 'document', 'location', 'Date', themeInit)(
        storage, makeStorage({}), globalThis.document, globalThis.location, deviceNight,
      );
      nodeAssert.ok(root.hasAttribute('data-wall-night'), 'Vorbedingung: theme-init setzt nachts data-wall-night');
      // 2. Router-Init: das gespeicherte Theme noch einmal (router.ts, Initialisierung)
      if (stored === 'dark' || stored === 'light') root.setAttribute('data-theme', stored);
      else root.removeAttribute('data-theme');
      // 3. syncWallMode aus der Navigation, danach ein Minutentakt in der Nacht
      atInstant(NIGHT, () => wall.syncWallMode('/'));
      const afterLoad = root.getAttribute('data-theme');
      atInstant(NIGHT, () => wall.syncWallMode('/'));
      const afterTick = root.getAttribute('data-theme');
      const night = root.hasAttribute('data-wall-night');
      // 4. der Takt um 06:00 stellt die Wahl des Nutzers zurueck
      atInstant(MORNING, () => wall.syncWallMode('/'));
      results.push({
        stored,
        afterLoad, afterTick, night,
        morning: root.getAttribute('data-theme'),
        morningNight: root.hasAttribute('data-wall-night'),
        kept: storage.getItem('yuvomi-theme'),
        statusBar,
      });
    } finally {
      tz.setDisplayTimeZone(null);
      registerTheme(/** @type {any} */ (null));
      Object.assign(globalThis, prev);
      if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
      else delete globalThis.localStorage;
    }
  }
  // statusBar: die Leiste zieht bei jedem Themenwechsel und am Morgen nach, im ruhigen Takt nie.
  nodeAssert.deepEqual(results, [
    { stored: null, afterLoad: 'dark', afterTick: 'dark', night: true, morning: null, morningNight: false, kept: null, statusBar: 2 },
    { stored: 'light', afterLoad: 'dark', afterTick: 'dark', night: true, morning: 'light', morningNight: false, kept: 'light', statusBar: 2 },
    { stored: 'dark', afterLoad: 'dark', afterTick: 'dark', night: true, morning: 'dark', morningNight: false, kept: 'dark', statusBar: 1 },
  ], `nachts dunkel nach dem Laden und im Takt, morgens die Wahl des Nutzers, yuvomi-theme unberuehrt - bekam ${JSON.stringify(results)}`);
});

// --------------------------------------------------------
// Widget-Konfiguration (public/utils/dashboard-widgets.ts)
//
// ANLASS: `normalizeDashboardConfig` sortiert eine inzwischen neu bekannte
// Widget-Id an ihrer Default-Position ein, nicht hinten. Bis 2026-09-23 hing
// daran zusaetzlich die Packung des Rasters (`isUserOrderedConfig` schaltete
// umsortierte Layouts auf die Quellordnung); das Raster packt seitdem immer
// dicht, die Einsortierung bleibt der Ort, an dem ein Neuzugang erscheint.
// --------------------------------------------------------

const widgets = await import('../public/utils/dashboard-widgets.ts');

// Ein Bestandslayout, dem genau `missing` fehlt - sonst der unveraenderte
// Default, so wie es ein Haushalt gespeichert hat, bevor es diese Id gab.
function layoutOhne(missing) {
  return widgets.DEFAULT_WIDGET_CONFIG
    .filter((w) => w.id !== missing)
    .map((w, i) => ({ ...w, order: i }));
}

// DIE LISTE STEHT HIER FEST, NICHT IHRE LAENGE, und der Unterschied ist die
// Lehre aus der Zahl, die vorher hier stand.
//
// Fest sein muss sie: ein Selektor, der aus `WIDGET_IDS` abgeleitet waere,
// koennte nie melden, dass sich `WIDGET_IDS` geaendert hat - er waere
// tautologisch und der Guard damit wertlos. Das war die Begruendung der Zahl,
// und sie gilt unveraendert.
//
// Eine ZAHL war trotzdem die falsche Form, und zwar genau am Merge: zwei
// Zweige, die je ein Widget ergaenzen, schreiben BEIDE `20` -> `21`. Git sieht
// zweimal dieselbe Aenderung und fuehrt sie konfliktfrei zusammen; danach hat
// `WIDGET_IDS` 22 Eintraege, hier steht 21, und die Suite ist auf main rot,
// obwohl jeder Zweig fuer sich gruen war.
//
// Die Liste loest beides auf einmal: sie meldet weiterhin JEDE Aenderung an
// WIDGET_IDS (ihr eigentlicher Zweck), und zwei Zweige, die je eine ANDERE Id
// ergaenzen, aendern dieselbe Zeile unterschiedlich - das ist ein Konflikt, den
// git meldet, statt ihn stillschweigend zu verschmelzen.
const ERWARTETE_WIDGET_IDS = [
  'tasks', 'calendar', 'meals', 'shopping', 'pantry', 'birthdays', 'countdown', 'budget',
  'rewards', 'health', 'cycle', 'fasting', 'nutrition', 'housekeeping', 'schedule',
  'school', 'waste', 'family', 'notes', 'weather', 'clock', 'metrics', 'quicklinks',
];

test('Widget-Merge: eine fehlende Id landet an ihrer Default-Position, nicht hinten', () => {
  assert(widgets.WIDGET_IDS.join(',') === ERWARTETE_WIDGET_IDS.join(','),
    `Reichweite: WIDGET_IDS ist ${widgets.WIDGET_IDS.join(',')}, erwartet ${ERWARTETE_WIDGET_IDS.join(',')}`);
  const falsch = widgets.WIDGET_IDS.filter((id) => {
    const merged = widgets.normalizeDashboardConfig(layoutOhne(id));
    return merged.map((w) => w.id).join(',') !== widgets.WIDGET_IDS.join(',');
  });
  assert(falsch.length === 0,
    `An die falsche Stelle einsortiert: ${falsch.join(', ')} - erwartet ist die Default-Position`);
});

test('Widget-Merge: zwei fehlende Ids behalten ihre Reihenfolge zueinander', () => {
  const zwei = widgets.DEFAULT_WIDGET_CONFIG
    .filter((w) => !['meals', 'shopping'].includes(w.id))
    .map((w, i) => ({ ...w, order: i }));
  const merged = widgets.normalizeDashboardConfig(zwei).map((w) => w.id);
  assert(merged.join(',') === widgets.WIDGET_IDS.join(','),
    `Zwei benachbarte Neuzugaenge kamen durcheinander: ${merged.join(',')}`);
});

test('Widget-Merge: eine fehlende Id am Anfang der Liste landet vorn, nicht hinten', () => {
  // Der Fall ohne Vorgaenger - `tasks` ist WIDGET_IDS[0]. Die Rueckwaertssuche
  // findet nichts und muss auf Position 0 fallen.
  const merged = widgets.normalizeDashboardConfig(layoutOhne('tasks'));
  assert(merged[0].id === 'tasks', `Erste Id landete auf Position ${merged.findIndex((w) => w.id === 'tasks')}`);
});

test('Widget-Merge: ein umsortiertes Layout laesst den Neuzugang seinem Vorgaenger folgen', () => {
  // Der Anlassfall ist der Demo-Haushalt (gemessen 2026-08-13): `weather` steht
  // dort ganz vorn, `clock` und `metrics` fehlen. Ein umsortiertes Layout hat
  // keine Default-Position mehr, nur noch Nachbarn - der Neuzugang haengt sich
  // an seinen Vorgaenger, nicht ans Ende. Das ist die Entscheidung, und sie
  // steht hier, weil sie sonst niemandem auffaellt.
  const demo = ['weather', 'family', 'budget', 'birthdays', 'rewards', 'notes',
    'tasks', 'calendar', 'shopping', 'meals', 'housekeeping', 'health', 'cycle']
    .map((id, i) => ({ id, order: i, visible: i < 6, size: '1x1' }));
  const merged = widgets.normalizeDashboardConfig(demo);
  const sichtbar = merged.filter((w) => w.visible).map((w) => w.id);
  // `countdown` ist der zweite Neuzugang in diesem Layout (#647) und belegt
  // dieselbe Zusicherung ein zweites Mal: sein Vorgaenger in WIDGET_IDS ist
  // `birthdays`, und dorthin gehoert er - nicht ans Ende.
  assert(sichtbar.join(',') === 'weather,metrics,family,budget,birthdays,countdown,rewards,notes',
    `Neuzugang an unerwarteter Stelle: ${sichtbar.join(',')}`);
});

test('Widget-Optionen reisen durch die Normalisierung, ohne dass sie jemand kennt (#814)', () => {
  const gespeichert = widgets.DEFAULT_WIDGET_CONFIG.map((w) => (
    w.id === 'tasks' ? { ...w, options: { categories: ['household'], erfunden: true } } : { ...w }
  ));
  const merged = widgets.normalizeDashboardConfig(gespeichert);
  const tasks = merged.find((w) => w.id === 'tasks');
  // options ist eine freie Form (Record<string, unknown>); diese Suite setzt categories als string[].
  assert(/** @type {string[] | undefined} */ (tasks?.options?.categories)?.[0] === 'household', 'die Auswahl ist unterwegs verlorengegangen');
  assert(tasks.options?.erfunden === true,
    'eine unbekannte Option muss durchgehen - sonst steht hier eine zweite Registry');
  // Und ein Widget ohne Optionen bekommt keine leere Klammer angehaengt.
  assert(!('options' in merged.find((w) => w.id === 'weather')),
    'ein leeres Optionsobjekt waere in jedem Layout dieselbe leere Klammer');
});

test('sameWidgetConfig sieht eine geaenderte Option (#814)', () => {
  // Sonst bietet der Toast nach einer reinen Optionsaenderung kein
  // „Rueckgaengig" an - genau der Fall, in dem die Aenderung am wenigsten
  // sichtbar ist.
  const a = widgets.DEFAULT_WIDGET_CONFIG.map((w) => ({ ...w }));
  const b = a.map((w) => (w.id === 'calendar' ? { ...w, options: { scope: 'mine' } } : { ...w }));
  assert(widgets.sameWidgetConfig(a, a.map((w) => ({ ...w }))), 'identische Layouts gelten als verschieden');
  assert(!widgets.sameWidgetConfig(a, b), 'eine geaenderte Option faellt nicht auf');
});

test('dashboardQuery uebersetzt Optionen in Parameter, die die Route versteht (#814)', () => {
  const mit = (id, options) => widgets.DEFAULT_WIDGET_CONFIG
    .map((w) => (w.id === id ? { ...w, options } : { ...w }));

  assert(widgets.dashboardQuery(widgets.DEFAULT_WIDGET_CONFIG) === '/dashboard',
    'ohne Optionen darf kein Parameter entstehen - sonst zahlt jeder Aufruf eine zweite Abfrage');
  assert(widgets.dashboardQuery(mit('calendar', { scope: 'mine' })) === '/dashboard?events_scope=mine',
    `Kalender-Parameter falsch: ${widgets.dashboardQuery(mit('calendar', { scope: 'mine' }))}`);
  assert(widgets.dashboardQuery(mit('calendar', { scope: 'all' })) === '/dashboard',
    '„alle" ist die Abwesenheit einer Einschraenkung, kein Parameter');
  // Die Geburtstags-Abwahl (#927) folgt derselben Regel, nur andersherum
  // notiert: gespeichert und geschickt wird das Wegnehmen, nicht das Haekchen.
  assert(widgets.dashboardQuery(mit('calendar', { birthdays: 'hide' })) === '/dashboard?events_birthdays=hide',
    `Geburtstags-Parameter falsch: ${widgets.dashboardQuery(mit('calendar', { birthdays: 'hide' }))}`);
  assert(widgets.dashboardQuery(mit('calendar', { birthdays: 'show' })) === '/dashboard',
    'die Zustimmung ist der Auslieferungszustand und braucht keinen Parameter');
  const beide = widgets.dashboardQuery(mit('calendar', { scope: 'mine', birthdays: 'hide' }));
  assert(beide === '/dashboard?events_scope=mine&events_birthdays=hide',
    `beide Kalender-Optionen zusammen falsch: ${beide}`);
  const zwei = widgets.dashboardQuery(mit('tasks', { categories: ['household', 'school'] }));
  assert(zwei === '/dashboard?tasks_category=household&tasks_category=school',
    `Kategorien falsch: ${zwei}`);
  assert(widgets.dashboardQuery(mit('tasks', { categories: [] })) === '/dashboard',
    'eine leere Auswahl ist keine Einschraenkung');
  const notes = widgets.dashboardQuery(mit('notes', { categories: [12, 34] }));
  assert(notes === '/dashboard?notes_category=12&notes_category=34',
    `Notiz-Kategorien falsch: ${notes}`);
  // Ein Layout, in dem es das Widget gar nicht gibt, darf nicht werfen.
  assert(widgets.dashboardQuery([]) === '/dashboard');
  assert(widgets.dashboardQuery(null) === '/dashboard');
});

// --------------------------------------------------------
// Das dichte Raster, nachgerechnet (Critique 2026-09-23; neu gefasst mit
// U1 b, DW-P1-3, Entscheidung Ulas 2026-10-26)
//
// `packGrid` rechnet `grid-auto-flow: row dense` fuer Kacheln mit reinen Spans
// nach - seit U1 b in feinen Spuren (4px), mit EINER Abweichung: passt eine
// breite Kachel an zwei Stellen gleich frueh, nimmt sie die mit dem kleineren
// Loch darueber (CSS bekommt dafuer ihre Spalte fest, `--tile-col`). Ob der
// Browser genauso packt, misst test:dashboard-surface-browser am gerenderten
// Raster - hier steht die Rechnung selbst.
// --------------------------------------------------------

const kachel = (id, cols, rows, size = `${cols}x${rows}`) => ({ id, cols, rows, size });

test('packGrid: dicht heisst, eine spaetere kleine Kachel fuellt das fruehere Loch', () => {
  // calendar 2x1 laesst rechts eine Zelle frei, tasks 2x1 passt nicht hinein,
  // notes 1x1 schon - `dense` setzt den Cursor fuer jede Kachel zurueck.
  const cells = widgets.packGrid([kachel('calendar', 2, 1), kachel('tasks', 2, 1), kachel('notes', 1, 1)], 3);
  assert(cells.map((r) => r.map((v) => v ?? '.').join(' ')).join(' / ')
    === 'calendar calendar notes / tasks tasks .', `Belegung: ${JSON.stringify(cells)}`);
  assert(widgets.gridHoleCount(cells) === 0, 'die letzte Zeile darf auslaufen, sie ist kein Loch');
});

test('packGrid: eine hohe Kachel belegt beide Zeilen, eine zu breite wird an der Kante gekappt', () => {
  const cells = widgets.packGrid([kachel('family', 1, 2), kachel('weather', 3, 1), kachel('notes', 2, 1)], 2);
  // weather ist breiter als das Raster: gerechnet wird mit zwei Spalten.
  assert(cells[0][0] === 'family' && cells[1][0] === 'family', `family: ${JSON.stringify(cells)}`);
  assert(cells[2].every((v) => v === 'weather'), `weather: ${JSON.stringify(cells)}`);
  assert(cells[0][1] === null && cells[1][1] === null && cells[3].every((v) => v === 'notes'),
    `notes passt nicht neben family und landet unten: ${JSON.stringify(cells)}`);
  assert(widgets.gridHoleCount(cells) === 2, 'neben family, ueber weather: ein Loch aus zwei Zellen');
});

/* U1 b, F9: FAST GLEICH FRUEH, WENIGER LOCH. Der Demo-Haushalt bei 1440px
 * (drei Spalten): die Familie endet 2 Spuren (8px) tiefer als die
 * Geburtstage. `dense` - und die erste Fassung dieser Regel (nur exakt gleich
 * frueh) - setzte das Wetter darum in Spalte 2-3, jede weitere breite Kachel
 * folgte ihm, und Spalte 1 blieb unter der Familie 536px leer. Bis zu einem
 * Kachelabstand spaeter gilt als gleich frueh: das Wetter beginnt links unter
 * der Familie, darueber bleiben 2 Spuren statt 98. */
test('U1 b, F9: packGrid - eine breite Kachel nimmt unter fast gleich fruehen Stellen die mit dem kleineren Loch', () => {
  const items = [kachel('family', 1, 100), kachel('birthdays', 1, 98), kachel('weather', 2, 50), kachel('metrics', 2, 35)];
  const at = (cells, id) => { for (let r = 0; r < cells.length; r += 1) { const c = cells[r].indexOf(id); if (c >= 0) return [r, c]; } return null; };
  const cells = widgets.packGrid(items, 3);
  nodeAssert.equal(widgets.GRID_END_SLACK, 5, 'gleich frueh heisst hoechstens ein Kachelabstand (5 Spuren, 20px)');
  nodeAssert.deepEqual(at(cells, 'weather'), [100, 0], 'das Wetter beginnt 8px spaeter links - nicht 8px frueher rechts');
  nodeAssert.deepEqual(at(cells, 'metrics'), [150, 0], 'die Kennzahlen folgen ihm, Spalte 1 bleibt im Raster');
  // Ohne Spielraum waere es die frueheste Stelle - genau der Befund F9.
  nodeAssert.deepEqual(at(widgets.packGrid(items, 3, { slack: 0 }), 'weather'), [98, 1]);
  // Viel spaeter ist nicht gleich frueh: dann gewinnt die frueheste.
  const tief = [kachel('family', 1, 100), kachel('birthdays', 1, 60), kachel('weather', 2, 50)];
  nodeAssert.deepEqual(at(widgets.packGrid(tief, 3), 'weather'), [60, 1]);
  // Mit fester Spalte rechnet packGrid wie CSS mit `grid-column-start`.
  const locked = widgets.packGrid(items.map((it) => (it.id === 'metrics' ? { ...it, col: 1 } : it)), 3);
  nodeAssert.equal(locked[150][1], 'metrics', 'eine feste Spalte gilt');
  nodeAssert.deepEqual([...widgets.wideTileColumns(items, 3)], [['weather', 0], ['metrics', 0]]);
});

/* EIN LOCH IST, WAS LEER STEHT (U1 b, F9). Seit die Kacheln so hoch sind wie
 * ihr Inhalt, enden die Spalten verschieden tief. U1 b zaehlte das Ende einer
 * Spalte nie - und meldete "0 Loecher", waehrend im Demo-Haushalt eine ganze
 * Spalte 536px leer stand. Jetzt ist nur ein ausgefranster Rand bis zu einem
 * Kachelabstand kein Loch. */
test('F9: gridHoleCount zaehlt das Loch mitten im Raster und ein Spaltenende laenger als ein Kachelabstand', () => {
  const enclosed = widgets.packGrid([kachel('a', 1, 10), kachel('b', 1, 4), kachel('c', 2, 3)], 2);
  nodeAssert.equal(widgets.gridHoleCount(enclosed), 6, 'unter b und ueber c: sechs Zellen Loch');
  const fringe = widgets.packGrid([kachel('a', 1, 10), kachel('b', 1, 5)], 2);
  nodeAssert.equal(widgets.gridHoleCount(fringe), 0, 'b endet 5 Spuren frueher: ein Rand, kein Loch');
  const ragged = widgets.packGrid([kachel('a', 1, 10), kachel('b', 1, 4)], 2);
  nodeAssert.equal(widgets.gridHoleCount(ragged), 6, 'b endet 6 Spuren frueher: ein Loch');
  const emptyColumn = widgets.packGrid([kachel('a', 1, 10), kachel('b', 1, 10)], 3);
  nodeAssert.equal(widgets.gridHoleCount(emptyColumn), 10, 'eine leere Spalte neben vollen ist ein Loch');
  nodeAssert.equal(widgets.gridHoleCount(ragged, { slack: Infinity }), 0, 'nur mitten im Raster (der Lueckenhinweis)');
});

const presets4 = (item) => [['1x1', 1, 1], ['2x1', 2, 1], ['1x2', 1, 2], ['2x2', 2, 2]]
  .map(([size, cols, rows]) => ({ size, cols, rows: item.base * rows, id: item.id }));

test('suggestGridHoleFill: schlaegt die Groesse vor, nach der kein Loch mehr gefuellt werden muss', () => {
  // Zwei Spalten: links die Familie (60 Spuren), rechts die Notizen (30), darunter
  // das Wetter ueber beide - unter den Notizen bleiben 30 Spuren Loch. Hoch (1x2)
  // sind die Notizen so hoch wie die Familie.
  const items = [
    { ...kachel('family', 1, 60, '1x2'), base: 30 },
    { ...kachel('notes', 1, 30, '1x1'), base: 30 },
    { ...kachel('weather', 2, 40, '2x1'), base: 40 },
  ];
  nodeAssert.ok(widgets.gridHoleCount(widgets.packGrid(items, 2)) > 0, 'Vorbedingung: ein Loch');
  nodeAssert.deepEqual(widgets.suggestGridHoleFill(items, 2, presets4), { id: 'notes', size: '1x2' });
});

test('suggestGridHoleFill: ohne Loch und ohne Ausweg schweigt er', () => {
  const own = (item) => [{ size: item.size, cols: item.cols, rows: item.rows }];
  assert(widgets.suggestGridHoleFill([kachel('a', 1, 1), kachel('b', 1, 1)], 2, own) === null,
    'eine volle Zeile hat kein Loch');
  assert(widgets.suggestGridHoleFill([kachel('a', 1, 60), kachel('b', 1, 30), kachel('c', 2, 40)], 2, own) === null,
    'ohne Kandidaten darf kein Vorschlag entstehen');
});

// --------------------------------------------------------
// Normalmodus ohne Loecher (Re-Critique 2026-09-27, A7 P2-12 / R10 L9; R21 D5;
// neu gefasst mit U1 b): nach rechts waechst nur, was Breite in Inhalt
// umsetzt (das Wetter), nach unten nur in ein echtes Loch, und was dann noch
// Loch ist, nimmt die Kachel links daneben. `fillGridSpans` ist die eine
// Rechnung, applyRowFill() setzt sie als Darstellung.
// --------------------------------------------------------

/** Die Positionen einer Packung: Id -> [Zeile, Spalte] der ersten Zelle. */
function positions(cells) {
  const pos = {};
  cells.forEach((row, r) => row.forEach((id, c) => { if (id && !pos[id]) pos[id] = [r, c]; }));
  return pos;
}

/** Bleibt jede Kachel, wo sie stand? Ihre Zeile ist dieselbe, und jede Zelle,
 *  die sie vor dem Fuellen belegte, belegt sie danach noch (gewachsen ist sie
 *  nach rechts, unten oder - seit F9 - links). */
function stays(before, after) {
  const top = (cells) => Object.fromEntries(Object.entries(positions(cells)).map(([id, [r]]) => [id, r]));
  return JSON.stringify(top(before)) === JSON.stringify(top(after))
    && before.every((row, r) => row.every((id, c) => !id || after[r]?.[c] === id));
}

/** Das freie Ende jeder Spalte in Spuren - unabhaengig von gridHoleCount gemessen. */
function columnEnds(cells) {
  return (cells[0] ?? []).map((_, c) => {
    let r = cells.length - 1;
    while (r >= 0 && !cells[r][c]) r -= 1;
    return cells.length - 1 - r;
  });
}

/** Gemessene Spuren (Inhalt + 5 Spuren Abstand) im Demo-Haushalt, 2026-10-27. */
const span = ([id, cols, rows]) => ({ id, cols, rows: rows + 5, wide: id === 'weather', grow: id !== 'metrics' });
const DEMO_SEED = [['family', 1, 95], ['birthdays', 1, 93], ['weather', 2, 45], ['metrics', 2, 30], ['rewards', 1, 62], ['notes', 2, 51]].map(span);
const DEMO_KIND = [['rewards', 1, 54], ['family', 1, 95], ['birthdays', 1, 93], ['weather', 2, 45], ['notes', 2, 51]].map(span);
const DEMO_ALLE = [['tasks', 1, 93], ['calendar', 1, 86], ['meals', 2, 58], ['shopping', 2, 76], ['pantry', 1, 59],
  ['birthdays', 1, 93], ['budget', 1, 94], ['rewards', 1, 74], ['health', 2, 44], ['cycle', 2, 45], ['fasting', 2, 75],
  ['nutrition', 2, 57], ['housekeeping', 1, 52], ['schedule', 1, 46], ['waste', 1, 46], ['family', 1, 95],
  ['notes', 1, 153], ['weather', 2, 45], ['clock', 2, 42], ['quicklinks', 2, 42]].map(span);

test('U1 b: rowFillSpans - nach rechts waechst nur, was Breite in Inhalt umsetzt', () => {
  nodeAssert.equal(typeof widgets.rowFillSpans, 'function', 'rowFillSpans fehlt in utils/dashboard-widgets.ts');
  // Notizen (2 Spalten) neben einem freien Rest: ohne `wide` waechst nichts.
  const items = [kachel('notes', 2, 20), kachel('weather', 2, 30)];
  nodeAssert.deepEqual([...widgets.rowFillSpans(items, 3)], [], 'Breite ohne Inhalt ist Leere quer (DW-P2-6)');
  nodeAssert.deepEqual([...widgets.rowFillSpans(items.map((it) => ({ ...it, wide: it.id === 'weather' })), 3)], [['weather', 3]],
    'das Wetter zeigt in der Breite mehr Tage');
  nodeAssert.equal(widgets.rowFillSpans(items, 1).size, 0, 'einspaltig gibt es keinen Rest');
});

test('U1 b, F9: rowFillSpans holes - schmal und breit in ein Loch, auch in ein leeres Spaltenende', () => {
  // 1024px im Demo-Haushalt: Belohnungen (schmal) unten links, rechts daneben
  // frei, darunter die Notizen ueber beide Spalten - ein Loch.
  const loch = [kachel('rewards', 1, 62), kachel('notes', 2, 51)];
  nodeAssert.deepEqual([...widgets.rowFillSpans(loch, 2, { holes: true })], [['rewards', 2]]);
  // Steht darunter nichts, ist es ein Spaltenende - seit F9 ein Loch, wenn es
  // laenger ist als ein Kachelabstand: auch die schmale Kachel waechst hinein.
  nodeAssert.deepEqual([...widgets.rowFillSpans([kachel('a', 1, 10), kachel('b', 1, 4)], 3, { holes: true })], [['b', 2]]);
  // Drei breite Kacheln in drei Spalten liessen eine ganze Spalte leer.
  nodeAssert.deepEqual([...widgets.rowFillSpans([kachel('a', 2, 10), kachel('b', 2, 10), kachel('c', 2, 10)], 3, { holes: true })],
    [['a', 3], ['b', 3], ['c', 3]]);
});

test('U1 b: columnFillSpans fuellt nur ein echtes Loch, kein Spaltenende', () => {
  nodeAssert.equal(typeof widgets.columnFillSpans, 'function', 'columnFillSpans fehlt in utils/dashboard-widgets.ts');
  // a ist hoeher als b, darunter c ueber beide: b waechst bis an c.
  nodeAssert.deepEqual([...widgets.columnFillSpans([kachel('a', 1, 10), kachel('b', 1, 4), kachel('c', 2, 3)], 2)], [['b', 10]]);
  // Ohne c ist es das Ende der Spalte: keine Hoehe ohne Inhalt.
  nodeAssert.deepEqual([...widgets.columnFillSpans([kachel('a', 1, 10), kachel('b', 1, 4)], 2)], []);
  // Eine Kachel, die so hoch ist wie ihr Inhalt (die Kennzahlreihe), waechst nicht.
  nodeAssert.deepEqual([...widgets.columnFillSpans([kachel('a', 1, 10), { ...kachel('b', 1, 4), grow: false }, kachel('c', 2, 3)], 2)], []);
});

test('U1 b: fillGridSpans - kein Loch im Demo-Haushalt (Erwachsene, Kind, alle Kacheln) bei 2, 3 und 4 Spalten', () => {
  nodeAssert.equal(typeof widgets.fillGridSpans, 'function', 'fillGridSpans fehlt in utils/dashboard-widgets.ts');
  for (const [name, items] of [['Seed', DEMO_SEED], ['Kind', DEMO_KIND], ['alle', DEMO_ALLE]]) {
    for (const cols of [2, 3, 4]) {
      const filled = widgets.fillGridSpans(items, cols);
      const before = widgets.packGrid(items, cols);
      const after = widgets.packGrid(filled, cols);
      nodeAssert.equal(widgets.gridHoleCount(after), 0, `${name}, ${cols} Spalten: Loch`);
      nodeAssert.ok(stays(before, after), `${name}, ${cols} Spalten: keine Kachel wechselt den Platz`);
      nodeAssert.ok(after.length <= before.length, `${name}, ${cols} Spalten: das Raster wird nicht hoeher`);
    }
  }
});

/* F9 (selbst eingebaut in p9, gemessen 2026-10-27): Demo-Haushalt bei 1440 und
 * 1920px, drei Spalten. Das Wetter setzte sich 8px frueher in Spalte 2-3,
 * Kennzahlen und Notizen folgten, und Spalte 1 blieb unter der Familie von
 * 1020 bis 1556px leer (536 x 372px); im Kinderkonto unter den Belohnungen
 * 588px. Gemessen wird das Spaltenende hier selbst, nicht mit gridHoleCount -
 * die Funktion, die das Loch uebersah, darf nicht ihre eigene Zeugin sein. */
test('F9: im Demo-Haushalt bleibt keine Spalte leer - das Wetter steht bei drei Spalten ueber die ganze Breite', () => {
  const slack = widgets.GRID_END_SLACK ?? 5;
  for (const [name, items] of [['Seed', DEMO_SEED], ['Kind', DEMO_KIND], ['alle', DEMO_ALLE]]) {
    for (const cols of [2, 3, 4]) {
      const filled = widgets.fillGridSpans(items, cols);
      const ends = columnEnds(widgets.packGrid(filled, cols));
      nodeAssert.ok(Math.max(...ends) <= slack, `${name}, ${cols} Spalten: Spaltenende ${JSON.stringify(ends)} Spuren`);
    }
  }
  for (const [name, items] of [['Seed', DEMO_SEED], ['Kind', DEMO_KIND]]) {
    const weather = widgets.fillGridSpans(items, 3).find((it) => it.id === 'weather');
    nodeAssert.deepEqual([weather.col ?? null, weather.cols], [0, 3], `${name}: das Wetter ab Spalte 1 ueber alle drei`);
  }
});

/* Dieselbe Frage an 3000 Zufallsraster (2-3 Spalten, 3-17 Kacheln, 100-580px
 * hoch, ein Drittel breit): vor F9 liessen 65 % ein Loch oder ein leeres
 * Spaltenende stehen. Was bleibt, liegt unter einem Teil einer breiten Kachel,
 * die links und rechts von hoeheren eingefasst ist - dort passt kein Rechteck. */
test('F9: von 3000 Zufallsrastern behalten weniger als 5 % ein Loch oder ein leeres Spaltenende', () => {
  const slack = widgets.GRID_END_SLACK ?? 5;
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  let bad = 0;
  for (let trial = 0; trial < 3000; trial += 1) {
    const cols = 2 + Math.floor(rnd() * 2);
    const items = Array.from({ length: 3 + Math.floor(rnd() * 15) }, (_, i) => ({
      id: `t${i}`, cols: rnd() < 0.35 ? 2 : 1, rows: 25 + Math.floor(rnd() * 120), grow: true,
    }));
    const after = widgets.packGrid(widgets.fillGridSpans(items, cols), cols);
    const enclosed = after.some((row, r) => row.some((id, c) => !id && after.slice(r + 1).some((below) => below[c])));
    if (enclosed || Math.max(...columnEnds(after)) > slack) bad += 1;
  }
  nodeAssert.ok(bad / 3000 < 0.05, `${(100 * bad / 3000).toFixed(1)} % der Raster mit Loch`);
});

test('U1 b: fillGridSpans - das Wachsen wirft die Packung nie um (Aequivalenz, 500 zufaellige Raster)', () => {
  // Gewachsen wird nur in Zellen, die nach der VOLLEN Packung leer sind - die
  // Neupackung mit den gefuellten Spannen laesst jede Kachel an ihrer Stelle.
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let trial = 0; trial < 500; trial += 1) {
    const cols = 2 + Math.floor(rnd() * 3);
    const items = Array.from({ length: 3 + Math.floor(rnd() * 15) }, (_, i) => ({
      id: `t${i}`, cols: rnd() < 0.35 ? 2 : 1, rows: 25 + Math.floor(rnd() * 120), wide: rnd() < 0.1,
    }));
    const before = widgets.packGrid(items, cols);
    const after = widgets.packGrid(widgets.fillGridSpans(items, cols), cols);
    nodeAssert.ok(stays(before, after), `Positionen verschoben (Versuch ${trial})`);
    nodeAssert.ok(after.length <= before.length, `das Raster wird hoeher (Versuch ${trial})`);
  }
});

/* Ein Raster aus Attrappen fuer applyRowFill: Spannen wie getComputedStyle sie
 * liest (Inhalt + 5 Spuren Abstand), Schreibzugriffe protokolliert. */
function stubGrid(spans, { columns = 3, log = null } = {}) {
  const tile = (id) => {
    const props = new Map();
    const dataset = new Proxy({ widgetId: id }, {
      set(target, key, value) { log?.push('write'); target[key] = value; return true; },
      deleteProperty(target, key) { log?.push('write'); delete target[key]; return true; },
    });
    return {
      dataset,
      querySelector: (sel) => (id === 'metrics' && sel.includes('metric-tiles') ? {} : null),
      style: { setProperty: (k, v) => { log?.push('write'); props.set(k, v); }, removeProperty: (k) => props.delete(k), props },
    };
  };
  const tiles = Object.keys(spans).map(tile);
  const grid = { children: tiles };
  const style = (el) => {
    log?.push('read');
    if (el === grid) return { gridTemplateColumns: Array(columns).fill('300px').join(' ') };
    const [cols, rows] = spans[el.dataset.widgetId];
    const filled = 'rowFill' in el.dataset ? Number(el.style.props.get('--widget-fill-span')) : cols;
    return { display: 'flex', gridColumnStart: 'auto', gridColumnEnd: `span ${filled}`, gridRowStart: 'auto', gridRowEnd: `span ${rows}` };
  };
  return { grid, tiles, style };
}
const GRID_SEED = Object.fromEntries(DEMO_SEED.map((it) => [it.id, [it.cols, it.rows]]));
const filledOf = (tiles) => tiles.filter((t) => 'rowFill' in t.dataset || 'colFill' in t.dataset || 'colLock' in t.dataset)
  .map((t) => [t.dataset.widgetId, t.style.props.get('--widget-fill-span') ?? null, t.style.props.get('--widget-fill-rows') ?? null, t.style.props.get('--tile-col') ?? null]);

/* DW-P2-4: ERST LESEN, DANN SCHREIBEN. Die Kacheln sind Container; ein
 * `getComputedStyle` nach dem ersten gesetzten Fuell-Attribut verlangte Stil
 * und Layout der ganzen Flaeche noch einmal (gemessen 8 ms bei 4x CPU, mitten
 * im Seitenwechsel). Ein frisches Raster wird ganz vorab gelesen; ein schon
 * gefuelltes setzt erst zurueck und kommt zum selben Ergebnis. */
test('DW-P2-4: applyRowFill liest alles, bevor es schreibt - und ein gefuelltes Raster fuellt gleich', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const log = [];
  const { grid, tiles, style } = stubGrid(GRID_SEED, { log });
  const vorher = globalThis.getComputedStyle;
  /** @type {any} */ (globalThis).getComputedStyle = style;
  try {
    __test.applyRowFill(/** @type {HTMLElement} */ (/** @type {unknown} */ (grid)));
    const firstWrite = log.indexOf('write');
    nodeAssert.ok(firstWrite > 0, 'Vorbedingung: es wird gefuellt');
    nodeAssert.equal(log.slice(firstWrite).filter((e) => e === 'read').length, 0, 'kein Lesen nach dem ersten Schreiben');
    const once = filledOf(tiles);
    // Neue Spaltenzahl (ResizeObserver): dasselbe Raster noch einmal.
    __test.applyRowFill(/** @type {HTMLElement} */ (/** @type {unknown} */ (grid)));
    nodeAssert.deepEqual(filledOf(tiles), once, 'ein schon gefuelltes Raster liest die gewaehlten Spannen, nicht die gefuellten');
  } finally {
    /** @type {any} */ (globalThis).getComputedStyle = vorher;
  }
});

/* U1 b / DW-P2-9: DER ANPASSEN-MODUS ZEIGT DASSELBE RASTER. Vorher nahm er alles
 * Wachstum zurueck - das Raster dort war ein anderes als danach. Jetzt fuellt
 * er wie der Normalmodus und markiert die Hoehe, die nur Platz ist, als Geist. */
test('U1 b: applyRowFill fuellt im Normal- und im Anpassen-Modus gleich - dort steht die Fuellung als Geist', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  nodeAssert.equal(typeof __test.applyRowFill, 'function', 'applyRowFill fehlt im __test-Export');
  const { grid, tiles, style } = stubGrid(GRID_SEED);
  const vorher = globalThis.getComputedStyle;
  /** @type {any} */ (globalThis).getComputedStyle = style;
  try {
    __test.applyRowFill(/** @type {HTMLElement} */ (/** @type {unknown} */ (grid)));
    const normal = filledOf(tiles);
    // Der Demo-Haushalt, drei Spalten (F9): das Wetter beginnt in Spalte 1 und
    // zeigt ueber alle drei Tage, Kennzahlen und Notizen schliessen den Rest
    // ihrer Zeile, "Belohnungen" fuellt das Loch ueber dem Wetter.
    nodeAssert.deepEqual(normal.find(([id]) => id === 'weather'), ['weather', '3', null, '1'], 'das Wetter ab Spalte 1 ueber alle drei');
    nodeAssert.deepEqual(normal.find(([id]) => id === 'notes'), ['notes', '3', null, '1']);
    nodeAssert.ok(normal.some(([id, , rows]) => id === 'rewards' && Number(rows) > GRID_SEED.rewards[1]), 'Belohnungen schliesst das Loch');
    nodeAssert.equal(tiles.filter((t) => 'ghostBlock' in t.dataset).length, 0, 'ausserhalb des Anpassens kein Geist');
    __test.applyRowFill(/** @type {HTMLElement} */ (/** @type {unknown} */ (grid)), { editing: true });
    nodeAssert.deepEqual(filledOf(tiles), normal, 'im Anpassen-Modus dasselbe Raster');
    const ghost = tiles.find((t) => t.dataset.widgetId === 'rewards');
    nodeAssert.ok('ghostBlock' in ghost.dataset, 'die Fuellhoehe der Belohnungen steht als Geist');
    nodeAssert.equal(Number(ghost.style.props.get('--tile-ghost-rows')), Number(normal.find(([id]) => id === 'rewards')[2]) - GRID_SEED.rewards[1]);
    // F9: kein Geist fuer Breite - Kennzahlen und Notizen laufen ueber die ganze Breite.
    nodeAssert.ok(tiles.every((t) => !('ghostInline' in t.dataset) && !t.style.props.has('--tile-ghost-cols')), 'kein Breiten-Geist ueber dem Inhalt');
  } finally {
    /** @type {any} */ (globalThis).getComputedStyle = vorher;
  }
});

/* F9 im Kinderkonto (drei Spalten): die Belohnungen enden 164px vor Familie
 * und Geburtstagen, Wetter und Notizen standen rechts, Spalte 1 blieb darunter
 * 588px leer. Jetzt wachsen beide nach links - ihre Spalte beginnt dort, und
 * die Belohnungen schliessen das Loch darueber (im Anpassen-Modus als Geist). */
test('F9: applyRowFill - wer nach links waechst, beginnt dort', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const { grid, tiles, style } = stubGrid(Object.fromEntries(DEMO_KIND.map((it) => [it.id, [it.cols, it.rows]])));
  const vorher = globalThis.getComputedStyle;
  /** @type {any} */ (globalThis).getComputedStyle = style;
  try {
    __test.applyRowFill(/** @type {HTMLElement} */ (/** @type {unknown} */ (grid)), { editing: true });
    const filled = filledOf(tiles);
    nodeAssert.deepEqual(filled.find(([id]) => id === 'weather'), ['weather', '3', null, '1']);
    nodeAssert.deepEqual(filled.find(([id]) => id === 'notes'), ['notes', '3', null, '1']);
    const rewards = tiles.find((t) => t.dataset.widgetId === 'rewards');
    nodeAssert.ok('ghostBlock' in rewards.dataset, 'die Belohnungen schliessen das Loch ueber dem Wetter');
  } finally {
    /** @type {any} */ (globalThis).getComputedStyle = vorher;
  }
});

/* DER LUECKENHINWEIS LIEST DIE GEWAEHLTEN GROESSEN, NICHT DIE GEFUELLTEN (p10).
 * Seit p9 fuellt der Anpassen-Modus wie die Ansicht, und `gridHoleSuggestion`
 * las die Spannen danach - mit der Fuellung, die das Loch schon schloss. Der
 * Hinweis schwieg so bei jedem Loch, das eine Kachel darueber schliesst:
 * gemessen 1440px, Geburtstage 1x2, Uhr, Aufgaben 1x2, Notizen breit - die Uhr
 * stand mit 202px Geist ueber den Notizen, und kein Hinweis
 * (test:dashboard-surface-browser). Die Attrappe liest Spannen wie das
 * Stylesheet: Breite aus der Groessenklasse, ueberstimmt von `data-row-fill`
 * und `data-col-lock`; Hoehe aus den Daten plus Abstand, ueberstimmt von
 * `data-col-fill`. */
test('p10: der Lueckenhinweis sieht das Loch, das die Fuellung im Anpassen-Modus schliesst', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  nodeAssert.equal(typeof __test.gridHoleSuggestion, 'function', 'gridHoleSuggestion fehlt im __test-Export');
  const GAP = 5;
  const sizes = {
    birthdays: { '1x1': 66, '2x1': 66, '1x2': 93, '2x2': 93 },
    clock: { '1x1': 41, '2x1': 42, '1x2': 47, '2x2': 48 },
    tasks: { '1x1': 66, '2x1': 66, '1x2': 93, '2x2': 93 },
    notes: { '1x1': 102, '2x1': 51, '1x2': 153, '2x2': 77 },
  };
  const chosen = { birthdays: '1x2', clock: '1x1', tasks: '1x2', notes: '2x1' };
  const attr = (name) => name.replace(/^data-/, '').replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const tiles = Object.entries(chosen).map(([id, size]) => {
    const props = new Map();
    const classes = new Set(['widget-wrapper', `widget-size--${size}`]);
    const dataset = {
      widgetId: id,
      spanRows: String(sizes[id][size]),
      spanSizes: Object.entries(sizes[id]).map(([s, r]) => `${s}:${r}`).join(','),
    };
    return {
      dataset,
      classList: Object.assign(classes, {
        replace(a, b) { if (!classes.has(a)) return false; classes.delete(a); classes.add(b); return true; },
        [Symbol.iterator]: () => [...Set.prototype.values.call(classes)][Symbol.iterator](),
      }),
      hasAttribute: (name) => attr(name) in dataset,
      removeAttribute: (name) => { delete dataset[attr(name)]; },
      setAttribute: (name, value) => { dataset[attr(name)] = String(value); },
      querySelector: () => null,
      querySelectorAll: () => [],
      style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k), props },
    };
  });
  const grid = {
    children: tiles,
    querySelectorAll: (sel) => (sel.includes('.widget-wrapper') ? tiles : []),
  };
  const style = (el) => {
    if (el === grid) return { gridTemplateColumns: '372px 372px 372px' };
    const size = [...el.classList].find((c) => c.startsWith('widget-size--')).slice('widget-size--'.length);
    let cols = size.startsWith('2') ? 2 : 1;
    if ('colLock' in el.dataset) cols = Number(el.style.props.get('--tile-span-cols'));
    if ('rowFill' in el.dataset) cols = Number(el.style.props.get('--widget-fill-span'));
    const rows = 'colFill' in el.dataset ? Number(el.style.props.get('--widget-fill-rows')) : Number(el.dataset.spanRows) + GAP;
    return { display: 'flex', gridColumnStart: 'auto', gridColumnEnd: `span ${cols}`, gridRowStart: 'auto', gridRowEnd: `span ${rows}` };
  };
  const vorher = globalThis.getComputedStyle;
  /** @type {any} */ (globalThis).getComputedStyle = style;
  try {
    __test.applyRowFill(/** @type {HTMLElement} */ (/** @type {unknown} */ (grid)), { editing: true });
    const clock = tiles.find((t) => t.dataset.widgetId === 'clock');
    nodeAssert.ok('colFill' in clock.dataset && 'ghostBlock' in clock.dataset, 'Vorbedingung: die Uhr schliesst das Loch, im Anpassen-Modus als Geist');
    nodeAssert.deepEqual(__test.gridHoleSuggestion(/** @type {HTMLElement} */ (/** @type {unknown} */ (grid))), { id: 'birthdays', size: '2x1' }, 'der Hinweis schlaegt die Groesse vor, nach der kein Loch entsteht');
    nodeAssert.ok('colFill' in clock.dataset && 'ghostBlock' in clock.dataset, 'die Probe nimmt die Fuellung zurueck, wie sie war');
    nodeAssert.equal([...clock.classList].filter((c) => c.startsWith('widget-size--')).join(), 'widget-size--1x1', 'und die Groessenklasse');
  } finally {
    /** @type {any} */ (globalThis).getComputedStyle = vorher;
  }
});


/* DAS FUELLEN IST VERDRAHTET (U1 b, DW-P2-4, DW-P2-9).
 * Was `applyRowFill` an eine Kachel schreibt (Attribut und Spanne), setzt erst
 * das Stylesheet ins Raster um, und nur ab zwei Spalten. Der Aufbau fuellt
 * direkt nach dem Zeichnen, solange das Layout sauber ist, genau einmal - im
 * Anpassen-Modus wie ausserhalb (WYSIWYG, dort als Geist). Und eine Geste fuellt
 * neu ohne Neuaufbau und ohne Auslegung: mit der Spaltenzahl der letzten. */
const beforeFillWiring = pendingTests.slice();
test('das Fuellen ist verdrahtet: CSS liest Spannen und Spalte, der Aufbau ruft es direkt nach dem Zeichnen, eine Geste ohne Auslegung', async () => {
  await Promise.allSettled(beforeFillWiring);
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const widgetIds = Object.keys(GRID_SEED);
  const cfg = widgetIds.map((id, order) => ({ id, visible: true, order, size: `${GRID_SEED[id][0]}x1` }));

  // 1. Was applyRowFill schreibt, rechnet dashboard.css in Rasterspannen um -
  //    ab zwei Spalten (768px), einspaltig nicht.
  const plain = stubGrid(GRID_SEED);
  await withGlobals({ getComputedStyle: plain.style }, () => __test.applyRowFill(/** @type {HTMLElement} */ (/** @type {unknown} */ (plain.grid))));
  const placed = { rowFill: 0, colFill: 0, colLock: 0 };
  // Jede Kachel so, wie applyRowFill sie hinterlaesst: Attribute und Inline-Stil.
  const attrs = { rowFill: 'data-row-fill', colFill: 'data-col-fill', colLock: 'data-col-lock' };
  const tree = overviewMarkup(plain.tiles.map((tile) => {
    const flags = Object.entries(attrs).filter(([key]) => key in tile.dataset).map(([, name]) => ` ${name}`).join('');
    const style = [...tile.style.props].map(([k, v]) => `${k}: ${v}`).join('; ');
    return `<div class="widget-wrapper" data-widget-id="${tile.dataset.widgetId}"${flags} style="${style}"></div>`;
  }).join(''));
  for (const tile of plain.tiles) {
    const el = elementOf(tree, `[data-widget-id="${tile.dataset.widgetId}"]`);
    const vars = Object.fromEntries(tile.style.props);
    for (const width of [768, 1440]) {
      const value = (/** @type {string} */ prop) => DASH.value(el, prop, { env: { viewport: width } });
      if ('colLock' in tile.dataset) {
        placed.colLock += 1;
        nodeAssert.equal(value('grid-column'), `${vars['--tile-col']} / span ${vars['--tile-span-cols']}`,
          `${tile.dataset.widgetId} (${width}px): die feste Spalte steht im Raster`);
      }
      if ('rowFill' in tile.dataset) {
        placed.rowFill += 1;
        // Die Langform gewinnt ueber die feste Spalte (spezifischer); ohne sie gilt die Kurzform.
        const end = value('grid-column-end') ?? value('grid-column')?.split('/').at(-1)?.trim();
        nodeAssert.equal(end, `span ${vars['--widget-fill-span']}`, `${tile.dataset.widgetId} (${width}px): die Breite der Fuellung steht im Raster`);
      }
      if ('colFill' in tile.dataset) {
        placed.colFill += 1;
        nodeAssert.equal(value('grid-row'), `span ${vars['--widget-fill-rows']}`, `${tile.dataset.widgetId} (${width}px): die Hoehe der Fuellung steht im Raster`);
      }
    }
    for (const prop of ['grid-column', 'grid-column-end', 'grid-row']) {
      nodeAssert.equal(DASH.value(el, prop, { env: { viewport: 390 } }), null, `${tile.dataset.widgetId}: einspaltig (390px) streckt nichts (${prop})`);
    }
  }
  nodeAssert.ok(placed.colLock && placed.colFill, `Reichweite: der Demo-Haushalt fuellt in Breite und Hoehe (${JSON.stringify(placed)})`);

  await withStage(OVERVIEW_STAGE, async () => {
    // 2. Der Aufbau fuellt direkt nach dem Zeichnen, einmal, vor der Verdrahtung des Anpassens.
    const grid = stubGrid(GRID_SEED);
    Object.assign(grid.grid, { querySelectorAll: () => [], childElementCount: grid.tiles.length });
    const { ses, log } = await overviewSession({ grid: grid.grid, widgetConfig: cfg });
    const wireRowFill = ses.wireRowFill;
    ses.wireRowFill = () => { log.push('fill'); wireRowFill(); };
    ses.wireDashboardEditMode = () => log.push('edit-wiring');
    /** @type {any} */ (globalThis).getComputedStyle = grid.style;
    ses.rebuildDashboard(cfg);
    nodeAssert.deepEqual(log.filter((e, i) => e !== 'draw' || log[i - 1] !== 'draw'), ['draw', 'fill', 'edit-wiring'],
      'gezeichnet, dann gefuellt, dann verdrahtet');
    nodeAssert.deepEqual(filledOf(grid.tiles), filledOf(plain.tiles), 'und gefuellt wie das Raster oben');
    nodeAssert.equal(grid.tiles.filter((t) => 'ghostBlock' in t.dataset).length, 0, 'ausserhalb des Anpassens kein Geist');
    log.length = 0;
    ses.rebuildDashboard(cfg);
    nodeAssert.equal(log.filter((e) => e === 'fill').length, 1, 'genau ein Fuellen je Aufbau');

    // 3. Im Anpassen-Modus fuellt derselbe Schritt dasselbe Raster, die Fuellhoehe als Geist.
    ses.isCustomizing = true;
    wireRowFill();
    nodeAssert.deepEqual(filledOf(grid.tiles), filledOf(plain.tiles), 'im Anpassen-Modus dasselbe Raster');
    nodeAssert.ok(grid.tiles.some((t) => 'ghostBlock' in t.dataset), 'die Fuellhoehe steht als Geist');

    // 4. Eine Geste fuellt neu, ohne Neuaufbau und ohne die Spalten zu lesen:
    //    zeigte das Raster jetzt zwei Spalten, faende die Geste das nicht heraus.
    //    (Kacheln, die ohne Daten stehen - eine, die nicht steht, nimmt der Patch heraus.)
    const PATCH_SEED = { birthdays: [1, 98], clock: [1, 47], tasks: [1, 98], notes: [2, 56], rewards: [1, 67] };
    const patchCfg = Object.entries(PATCH_SEED).map(([id, [cols]], order) => ({ id, visible: true, order, size: `${cols}x1` }));
    /** @param {number} columns @param {any} target */
    const fillAt = (columns, target) => {
      const style = target.style;
      return (/** @type {any} */ el) => (el === target.grid ? { gridTemplateColumns: Array(columns).fill('300px').join(' ') } : style(el));
    };
    const drei = stubGrid(PATCH_SEED);
    const zwei = stubGrid(PATCH_SEED);
    /** @type {any} */ (globalThis).getComputedStyle = fillAt(3, drei);
    __test.applyRowFill(/** @type {any} */ (drei.grid), { editing: true });
    /** @type {any} */ (globalThis).getComputedStyle = fillAt(2, zwei);
    __test.applyRowFill(/** @type {any} */ (zwei.grid), { editing: true });
    nodeAssert.notDeepEqual(filledOf(drei.tiles), filledOf(zwei.tiles), 'Vorbedingung: zwei und drei Spalten fuellen verschieden');

    const patched = stubGrid(PATCH_SEED);
    for (const tile of patched.tiles) {
      Object.assign(tile, { classList: element().classList, children: [], matches: () => false, isConnected: true, remove() { log.push(`gone ${tile.dataset.widgetId}`); } });
    }
    Object.assign(patched.grid, {
      before() {}, isConnected: true, childElementCount: patched.tiles.length,
      /** @param {string} sel */ querySelectorAll: (sel) => (sel.includes('.widget-wrapper[data-widget-id]') ? patched.tiles : []),
      /** @param {any} node @param {any} ref */ insertBefore(node, ref) { const c = patched.grid.children; c.splice(c.indexOf(node), 1); c.splice(ref ? c.indexOf(ref) : c.length, 0, node); },
    });
    const gesture = await overviewSession({ grid: patched.grid, widgetConfig: patchCfg, isCustomizing: true, glanceVisible: true, steps: ['grid', 'customize'] });
    // Der Aufbau im Anpassen-Modus hat das Raster bei drei Spalten gefuellt.
    /** @type {any} */ (globalThis).getComputedStyle = fillAt(3, patched);
    gesture.ses.wireRowFill();
    gesture.ses.rebuildDashboard = () => gesture.log.push('rebuild');
    gesture.ses.planGridHint = () => null;
    gesture.ses.applyGridHintAfterPaint = () => {};
    gesture.ses.drawnTiles = patchCfg;
    gesture.ses.drawnBodies = new Map(patchCfg.map((w) => [w.id, '<div class="widget"></div>']));
    // Was die Geste aendert, nimmt die Fuellung mit: sie muss neu fuellen, nicht stehen lassen.
    for (const tile of patched.tiles) {
      for (const key of ['rowFill', 'colFill', 'colLock', 'ghostBlock']) delete /** @type {Record<string, string>} */ (tile.dataset)[key];
      tile.style.props.clear();
    }
    nodeAssert.deepEqual(filledOf(patched.tiles), [], 'Vorbedingung: vor der Geste ist nichts gefuellt');
    let gridReads = 0;
    const layoutNow = fillAt(2, patched);
    /** @type {any} */ (globalThis).getComputedStyle = (/** @type {any} */ el) => { if (el === patched.grid) gridReads += 1; return layoutNow(el); };
    gesture.ses.patchCustomize();
    nodeAssert.deepEqual(gesture.log.filter((e) => e === 'rebuild' || e === 'draw' || String(e).startsWith('gone')), [], `die Geste baut die Flaeche nicht neu (${gesture.log.join(', ')})`);
    nodeAssert.equal(gridReads, 0, 'die Geste liest die Spaltenzahl nicht aus dem Layout');
    nodeAssert.deepEqual(filledOf(patched.tiles), filledOf(drei.tiles), 'sie fuellt neu, mit der Spaltenzahl der letzten Auslegung (drei)');
    gesture.abort();
  });
});

// --------------------------------------------------------
// U1 b (DW-P1-3): die Hoehe kommt aus den Daten. Eine Liste zeigt so viele
// Zeilen, wie die Daten hergeben und die Groesse erlaubt, und ist genau so
// hoch: `contentSpanRows` rechnet daraus die Rasterspuren.
// --------------------------------------------------------

test('U1 b: contentSpanRows - Zeilen aus den Daten, die Groesse ist die Obergrenze, leer ist eine Zeile', () => {
  nodeAssert.equal(typeof widgets.contentSpanRows, 'function', 'contentSpanRows fehlt in utils/dashboard-widgets.ts');
  const g = widgets.TILE_GEOMETRY;
  const spurenFuer = (px) => Math.ceil(px / g.unit - 1e-6);
  // Aequivalenz gegen die Datenzeilen: fuer jede Zahl an Eintraegen, jede
  // Obergrenze und jeden Rest dieselbe Rechnung wie Zeile fuer Zeile gezaehlt.
  for (const cap of [3, 5, 8, 12]) {
    for (let items = 0; items <= 14; items += 1) {
      for (const extraTotal of [0, 4]) {
        const total = items + extraTotal;
        const r = widgets.contentSpanRows({ items, total, cap });
        const shown = Math.min(items, cap);
        let px = g.frame + g.head;
        if (!shown) px += g.empty;
        else {
          px += g.rowsPad;
          for (let i = 0; i < shown; i += 1) px += g.row;
          if (total > shown) px += g.more;
        }
        nodeAssert.equal(r.shown, shown, `cap ${cap}, ${items} Eintraege: gezeigt`);
        nodeAssert.equal(r.rest, total - shown, `cap ${cap}, ${items}/${total}: Rest`);
        nodeAssert.equal(r.rows, spurenFuer(px), `cap ${cap}, ${items}/${total}: Spuren`);
      }
    }
  }
  // Leer ist genau eine Zeile, in jeder Groesse.
  const leer = widgets.contentSpanRows({ items: 0, cap: 5 });
  nodeAssert.equal(leer.rows, widgets.contentSpanRows({ items: 0, cap: 3 }).rows);
  nodeAssert.ok(leer.rows * g.unit < g.frame + g.head + g.rowsPad + 2 * g.row, 'eine leere Kachel ist nicht hoeher als eine mit einer Zeile');
  // Die Obergrenze haelt: mehr Daten machen die Kachel nicht hoeher.
  nodeAssert.equal(widgets.contentSpanRows({ items: 9, cap: 5 }).rows, widgets.contentSpanRows({ items: 50, cap: 5 }).rows);
  // Ohne "+N weitere" (more: false), eigene Zeilenhoehe, feste Teile, eigener Aufbau, ohne Karte.
  nodeAssert.equal(widgets.contentSpanRows({ items: 7, cap: 5, more: false }).rows, spurenFuer(g.frame + g.head + g.rowsPad + 5 * g.row));
  nodeAssert.equal(widgets.contentSpanRows({ items: 2, row: 77, extra: 64 }).rows, spurenFuer(g.frame + g.head + g.rowsPad + 2 * 77 + 64));
  nodeAssert.equal(widgets.contentSpanRows({ body: 125 }).rows, spurenFuer(g.frame + g.head + 125));
  nodeAssert.equal(widgets.contentSpanRows({ body: 119, bare: true }).rows, spurenFuer(119));
});

/* Dieselben Masse wie das Stylesheet - sonst rechnete die Kachel eine andere
 * Hoehe, als der Browser zeichnet, und die Spuren waechsen nach. */
test('U1 b: TILE_GEOMETRY sind die Masse aus dashboard.css und tokens.css', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const g = widgets.TILE_GEOMETRY;
  // Eine echte Listenkachel im Raster: Rahmen, Karte, Zeilenkoerper, Zeilen.
  const tasks = Array.from({ length: 3 }, (_, i) => ({ id: i + 1, title: `T${i}`, priority: 'none', status: 'open', assigned_users: [] }));
  const w = /** @type {WidgetConfig} */ ({ id: 'tasks', visible: true, order: 0, size: '1x2' });
  const wrapperHtml = markupOf(__test.renderWidgetWrapper(w, __test.renderUrgentTasks(/** @type {Task[]} */ (tasks), 3, '1x2'), {}));
  const tree = overviewMarkup(wrapperHtml);
  const grid = elementOf(tree, '.dashboard__grid');
  const wrapper = elementOf(tree, '.widget-wrapper');
  const row = elementOf(tree, '.widget__rows > .list-row');
  const body = elementOf(tree, '.widget__body--rows');
  const tileRows = Number(/--tile-rows: (\d+)/.exec(wrapperHtml)?.[1]);
  nodeAssert.ok(tileRows > 0, 'Reichweite: der Rahmen meldet seine Hoehe (--tile-rows)');
  for (const width of [768, 1024, 1440]) {
    const at = { env: { viewport: width } };
    // Eine Spur ist so hoch, wie die Rechnung annimmt, und waechst mit, statt Inhalt ragen zu lassen.
    nodeAssert.equal(DASH.value(grid, 'grid-auto-rows', at), `minmax(${g.unit}px, auto)`, `${width}px: eine Spur ist ${g.unit}px und waechst mit`);
    nodeAssert.equal(px(DASH.value(grid, 'row-gap', at)), 0, `${width}px: den Abstand tragen die Spuren, nicht das Raster`);
    // Der Abstand zwischen zwei Kacheln in Spuren ist die Rasterluecke - unten wie zur Seite.
    const gap = px(DASH.value(grid, '--dashboard-grid-gap', at));
    const gapRows = Number(DASH.value(wrapper, '--tile-gap-rows', at));
    nodeAssert.equal(gapRows * g.unit, gap, `${width}px: ${gapRows} Spuren Abstand = ${gap}px Rasterluecke`);
    // Die Kachel spannt die Spuren, die sie meldet, plus den Abstand - und den Abstand traegt ihr Rahmen.
    const span = /^span (.+)$/.exec(DASH.value(wrapper, 'grid-row-end', at) ?? '')?.[1];
    nodeAssert.equal(span && px(span), tileRows + gapRows, `${width}px: --tile-rows ${tileRows} spannt ${tileRows} Spuren plus Abstand`);
    nodeAssert.equal(px(DASH.value(wrapper, 'margin-block-end', at)), gap, `${width}px: den Abstand traegt der Rahmen`);
    // Zeile und Polster der Zeilenkachel sind die, mit denen contentSpanRows rechnet.
    nodeAssert.equal(px(DASH.value(row, 'block-size', at)), g.row, `${width}px: Zeilenhoehe`);
    nodeAssert.equal(px(DASH.value(body, 'padding-block-start', at)) + px(DASH.value(body, 'padding-block-end', at)), g.rowsPad, `${width}px: Polster der Zeilenkachel`);
  }
  nodeAssert.equal(DASH.value(wrapper, 'grid-row-end', { env: { viewport: 390 } }), null, 'einspaltig (390px) rechnet niemand Spuren');
});

/* Die Spanne jeder Listenkachel ist die ihrer gezeichneten Zeilen - gezaehlt
 * im Markup, nicht behauptet. */
test('U1 b: jede Listenkachel meldet die Spuren ihrer gezeichneten Zeilen (data-span-rows)', async () => {
  const dash = await import('../public/pages/dashboard/index.ts');
  const { __test } = dash;
  const g = widgets.TILE_GEOMETRY;
  // Gezaehlt wird, was ohne Streckung steht - Zusatzzeilen (U14) traegt die
  // Kachel mit, sie zaehlen erst, wenn applyRowFill sie zeigt.
  const zeilen = (html) => (html.match(/<[a-z]+ class="list-row [^>]*>/g) ?? []).filter((tag) => !/data-fill-row/.test(tag)).length;
  const fuss = (html) => /class="(widget-list-more|countdown-more|pantry-widget-more|waste-widget-more)"/.test(html);
  const spuren = (html) => Number(/data-span-rows="(\d+)"/.exec(html)?.[1]);
  const erwartet = (html) => {
    const n = zeilen(html);
    const px = n ? g.frame + g.head + g.rowsPad + n * g.row + (fuss(html) ? g.more : 0) : g.frame + g.head + g.empty;
    return Math.ceil(px / g.unit - 1e-6);
  };
  const tasks = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, title: `T${i}`, priority: 'none', status: 'open', assigned_users: [] }));
  const birthdays = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `B${i}`, days_until: i + 1, next_birthday: '2027-01-01' }));
  for (const size of ['1x1', '1x2', '2x2']) {
    for (const n of [0, 1, 3, 5, 7]) {
      for (const html of [
        markupOf(__test.renderUrgentTasks(/** @type {Task[]} */ (tasks(n)), n + 2, size)),
        markupOf(dash.renderUpcomingBirthdays(birthdays(n), size, n)),
        markupOf(__test.renderPantryWidget(/** @type {Parameters<typeof __test.renderPantryWidget>[0]} */ (/** @type {unknown} */ ({ items: birthdays(n).map((b) => ({ ...b, days_left: 2 })), total: n })), size)),
      ]) {
        nodeAssert.equal(spuren(html), erwartet(html), `${size}, ${n} Eintraege: ${html.slice(0, 60)}`);
      }
    }
  }
});

/* U14 (Entscheidung Ulas 2026-10-27): HOEHE WIRD INHALT. Bekommt eine
 * Listenkachel beim Fuellen mehr Hoehe, als ihre Daten melden, zeigt sie darin
 * weitere geladene Zeilen - und "+N weitere" zaehlt herunter. Die Spanne bleibt
 * die ohne Zusatzzeilen (keine Rueckkopplung in die Packung). */
test('U14: fillRowCount - so viele Zusatzzeilen, wie ganz in die zugeteilten Spuren passen', () => {
  nodeAssert.equal(typeof widgets.fillRowCount, 'function', 'fillRowCount fehlt in utils/dashboard-widgets.ts');
  nodeAssert.equal(widgets.fillRowCount([60, 74, 81], 59), 0, 'nicht gestreckt: keine');
  nodeAssert.equal(widgets.fillRowCount([60, 74, 81], 60), 1);
  nodeAssert.equal(widgets.fillRowCount([60, 74, 81], 80), 2, 'eine angeschnittene Zeile steht nicht');
  nodeAssert.equal(widgets.fillRowCount([60, 74, 81], 400), 3, 'nie mehr, als geladen ist');
  nodeAssert.equal(widgets.fillRowCount([], 400), 0, 'ohne Mehrdaten bleibt der Platz leer');
});

/** Die Zusatzzeilen einer Kachel: Spuren je Stufe und die markierten Zeilen. */
function fillOf(html) {
  const steps = (/data-fill-steps="([0-9,]*)"/.exec(html)?.[1] ?? '').split(',').filter(Boolean).map(Number);
  // Die Klasse steht nicht immer vorn: gebundene Attribute setzt lit hinter die festen.
  const rows = (html.match(/<[a-z]+(?: [^>]*)? class="(?:list-row|note-item|budget-widget__top-row|rewards-recent__row)[ "][^>]*>/g) ?? []).filter((tag) => /data-fill-row/.test(tag)).length;
  return { steps, rows, base: Number(/data-span-rows="(\d+)"/.exec(html)?.[1]) };
}

test('U14: jede Listenkachel traegt ihre geladenen Zeilen mit - und rechnet ihre Spuren mit derselben Geometrie', async () => {
  const dash = await import('../public/pages/dashboard/index.ts');
  const { __test } = dash;
  const g = widgets.TILE_GEOMETRY;
  const spurenFuer = (px) => Math.ceil(px / g.unit - 1e-6);
  const many = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const tasks = many(5, (i) => ({ id: i + 1, title: `T${i}`, priority: 'none', status: 'open', assigned_users: [] }));
  const birthdays = many(8, (i) => ({ id: i + 1, name: `B${i}`, days_until: i + 1, next_birthday: '2027-01-01' }));
  // Aufgaben 1x1: drei stehen, zwei sind geladen und warten, 12 offen insgesamt.
  const t11 = markupOf(__test.renderUrgentTasks(tasks, 12, '1x1'));
  const f = fillOf(t11);
  nodeAssert.equal(f.rows, 2, 'Aufgaben 1x1: die zwei geladenen, nicht gezeigten Zeilen stehen im Markup');
  const rowsPx = (n, rest) => g.frame + g.head + g.rowsPad + n * g.row + (rest > 0 ? g.more : 0);
  nodeAssert.deepEqual(f.steps, [spurenFuer(rowsPx(4, 8)), spurenFuer(rowsPx(5, 7))], 'Spuren mit 1 und 2 Zusatzzeilen');
  nodeAssert.equal(f.base, spurenFuer(rowsPx(3, 9)), 'die Spanne bleibt die ohne Zusatzzeilen');
  nodeAssert.match(t11, /data-fill-more data-more-rest="9" data-more-key="dashboard\.tasksMore"/, '"+N weitere" kennt seinen Rest');
  // Hoch zeigt die Aufgabenkachel alle fuenf geladenen: nichts wartet.
  nodeAssert.deepEqual(fillOf(markupOf(__test.renderUrgentTasks(tasks, 12, '1x2'))).steps, [], '1x2: ohne Mehrdaten keine Stufe');
  // Geburtstage 1x2: der Server liefert acht (U14), die Kachel zeigt fuenf.
  const b12 = fillOf(markupOf(dash.renderUpcomingBirthdays(birthdays, '1x2', 8)));
  nodeAssert.equal(b12.rows, 3);
  nodeAssert.deepEqual(b12.steps, [6, 7, 8].map((n) => spurenFuer(rowsPx(n, 8 - n))), 'die letzte Stufe ohne "+N weitere"');
  // Jede Listenkachel macht mit (eine Mechanik, keine Einzelloesung).
  const pantry = markupOf(__test.renderPantryWidget({ items: many(5, (i) => ({ name: `P${i}`, days_left: i })), total: 9 }, '1x1'));
  nodeAssert.equal(fillOf(pantry).rows, 2, 'Vorrat');
  const waste = markupOf(__test.renderWasteWidget({ items: many(5, (i) => ({ type: { id: i + 1, name: `W${i}`, sort_order: i }, next: null })) }, '1x1'));
  nodeAssert.equal(fillOf(waste).rows, 2, 'Entsorgung');
  const schedule = markupOf(__test.renderScheduleWidget({ hasTypes: true, entries: many(5, (i) => ({ user_id: i + 1, shift_type: null })) }, many(5, (i) => ({ id: i + 1, display_name: `U${i}` })), '1x1'));
  nodeAssert.equal(fillOf(schedule).rows, 2, 'Schichtplan');
  const notes = markupOf(__test.renderPinnedNotes(many(5, (i) => ({ id: i + 1, title: `N${i}`, content: 'x', categories: [] })), '1x1', 8));
  nodeAssert.equal(fillOf(notes).rows, 2, 'Notizen');
  const kids = many(4, (i) => ({ id: 20 + i, display_name: `K${i}`, balance: 5 }));
  const rewards = markupOf(__test.renderRewardsWidget({ view: 'approver', me: 1, standings: kids, catalog: [], pending: 0 }, '1x1'));
  nodeAssert.equal(fillOf(rewards).rows, 2, 'Belohnungen (Familie)');
  const recent = many(3, (n) => ({ delta: n + 1, reason: `R${n}`, type: 'earn', created_at: '2026-09-01T08:00:00Z' }));
  const self = markupOf(__test.renderRewardsWidget({ view: 'self', me: 7, standings: [{ id: 7, display_name: 'Emma', balance: 4 }], catalog: [], recent }, '1x1'));
  nodeAssert.equal(fillOf(self).rows, 3, 'Belohnungen (eigene Sicht): die juengsten Punkte');
  nodeAssert.match(self, /class="rewards-self__recent" data-fill-group/, 'mit der ersten Zeile kommt die Ueberschrift');
  const budget = markupOf(__test.renderBudgetWidget({ entryCount: 4, income: 3000, expenses: 1200, balance: 1800,
    topExpenses: many(5, (i) => ({ category: `c${i}`, amount: 100 - i })) }, 'EUR', '1x2'));
  nodeAssert.equal(fillOf(budget).rows, 2, 'Budget hoch: zwei Kategorien mehr');
  const now = new Date();
  const soon = (h) => new Date(now.getTime() + h * 3600e3).toISOString();
  const events = many(5, (i) => ({ id: i + 1, title: `E${i}`, start_datetime: soon(i + 2), end_datetime: soon(i + 3) }));
  const cal = markupOf(__test.renderCalendarWidget({ upcomingEvents: events }, '1x1', {}));
  nodeAssert.equal(fillOf(cal).rows, 2, 'Kalender 1x1: die Kommenden, die die Stufe geladen hat');
  nodeAssert.match(cal, /data-fill-more data-more-rest="2"/, '"Weitere im Kalender" geht, wenn alle Geladenen stehen');
  // Am Telefon wird nicht gestreckt - dort traegt keine Kachel Zusatzzeilen.
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { ...(globalThis.window ?? {}), matchMedia: () => ({ matches: true }) } });
  try {
    nodeAssert.equal(fillOf(markupOf(__test.renderUrgentTasks(tasks, 12, '1x1'))).rows, 0, 'Telefon: keine Zusatzzeile');
  } finally {
    if (saved) Object.defineProperty(globalThis, 'window', saved);
    else delete globalThis.window;
  }
});

test('U14: jede Stufe ist die Hoehe der Kachel mit genau so vielen Zeilen (Aequivalenz gegen das Markup)', async () => {
  const dash = await import('../public/pages/dashboard/index.ts');
  const g = widgets.TILE_GEOMETRY;
  const birthdays = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, name: `B${i}`, days_until: i + 1, next_birthday: '2027-01-01' }));
  let stufen = 0;
  for (const size of ['1x1', '1x2']) {
    for (const n of [0, 2, 4, 6, 8]) {
      for (const total of [n, n + 3]) {
        const html = markupOf(dash.renderUpcomingBirthdays(birthdays(n), size, total));
        const { steps, rows, base } = fillOf(html);
        nodeAssert.equal(steps.length, rows, `${size}, ${n}/${total}: eine Stufe je Zusatzzeile`);
        const shown = (html.match(/<[a-z]+ class="list-row [^>]*>/g) ?? []).length - rows;
        steps.forEach((spuren, i) => {
          const k = i + 1;
          const px = g.frame + g.head + g.rowsPad + (shown + k) * g.row + (total - shown - k > 0 ? g.more : 0);
          nodeAssert.equal(spuren, Math.ceil(px / g.unit - 1e-6), `${size}, ${n}/${total}: Stufe ${k}`);
          nodeAssert.ok(spuren > (i ? steps[i - 1] : base), 'jede Stufe ist hoeher als die vorige');
        });
        stufen += steps.length;
      }
    }
  }
  nodeAssert.ok(stufen >= 10, `Vorbedingung: Kacheln mit Zusatzzeilen geprueft (${stufen} Stufen)`);
});

/** Eine Kachel-Attrappe mit Zusatzzeilen fuer applyRowFill. */
function fillTile(tile, { steps, rows = steps.length, rest = rows + 2, key = 'dashboard.tasksMore', spanRows }) {
  const attrs = (bag) => ({ toggleAttribute: (name, on) => { if (on) bag.add(name); else bag.delete(name); }, has: (name) => bag.has(name) });
  const zeilen = Array.from({ length: rows }, () => attrs(new Set()));
  const more = { ...attrs(new Set()), dataset: { moreRest: String(rest), moreKey: key }, textContent: `+${rest}` };
  tile.dataset.fillSteps = steps.join(',');
  tile.dataset.spanRows = String(spanRows);
  tile.querySelectorAll = (sel) => (sel === '[data-fill-row]' ? zeilen : sel === '[data-fill-more]' ? [more] : []);
  return { zeilen, more, shown: () => zeilen.filter((z) => z.has('data-fill-on')).length };
}

test('U14: applyRowFill zeigt im gestreckten Platz weitere Zeilen - und die Packung bleibt, wie sie ohne sie war', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const vorher = globalThis.getComputedStyle;
  try {
    // Ohne Zusatzzeilen: das Raster des Demo-Haushalts (Belohnungen schliessen
    // ueber dem Wetter ein Loch, drei Spalten).
    const plain = stubGrid(GRID_SEED);
    /** @type {any} */ (globalThis).getComputedStyle = plain.style;
    __test.applyRowFill(/** @type {HTMLElement} */ (/** @type {unknown} */ (plain.grid)));
    const ohne = filledOf(plain.tiles);
    const zugeteilt = Number(ohne.find(([id]) => id === 'rewards')[2]) - 5;
    // Dieselben Spannen, die Belohnungen haben drei Zusatzzeilen: zwei passen.
    const own = GRID_SEED.rewards[1] - 5;
    const stub = stubGrid(GRID_SEED);
    /** @type {any} */ (globalThis).getComputedStyle = stub.style;
    const rewards = stub.tiles.find((t) => t.dataset.widgetId === 'rewards');
    const steps = [own + 14, zugeteilt - 1, zugeteilt + 13];
    const fill = fillTile(rewards, { steps, rest: 5, spanRows: own });
    __test.applyRowFill(/** @type {HTMLElement} */ (/** @type {unknown} */ (stub.grid)));
    nodeAssert.deepEqual(filledOf(stub.tiles), ohne, 'die Zusatzzeilen veraendern die Packung nicht');
    nodeAssert.equal(fill.shown(), 2, 'so viele, wie ganz in die zugeteilte Hoehe passen');
    nodeAssert.equal(rewards.dataset.fillShown, '2');
    nodeAssert.equal(fill.more.textContent, 'dashboard.tasksMore{"count":3}', '"+N weitere" zaehlt herunter');
    nodeAssert.ok(!fill.more.has('data-fill-gone'));
    // Im Anpassen-Modus steht als Geist nur noch der Rest.
    __test.applyRowFill(/** @type {HTMLElement} */ (/** @type {unknown} */ (stub.grid)), { editing: true });
    nodeAssert.deepEqual(filledOf(stub.tiles), ohne, 'Anpassen = Normal');
    nodeAssert.equal(Number(rewards.style.props.get('--tile-ghost-rows')), zugeteilt - steps[1], 'der Geist ist der Platz unter der letzten Zusatzzeile');
    // Passt alles, geht "+N weitere".
    const all = stubGrid(GRID_SEED);
    /** @type {any} */ (globalThis).getComputedStyle = all.style;
    const r2 = all.tiles.find((t) => t.dataset.widgetId === 'rewards');
    const fill2 = fillTile(r2, { steps: [own + 14, own + 27], rest: 2, spanRows: own });
    __test.applyRowFill(/** @type {HTMLElement} */ (/** @type {unknown} */ (all.grid)));
    nodeAssert.equal(fill2.shown(), 2);
    nodeAssert.ok(fill2.more.has('data-fill-gone'), 'alles steht: keine Fusszeile mehr');
    // Eine Kachel, die nicht gestreckt ist, zeigt keine Zusatzzeile.
    const fam = all.tiles.find((t) => t.dataset.widgetId === 'family');
    const fill3 = fillTile(fam, { steps: [GRID_SEED.family[1] - 5 + 14], spanRows: GRID_SEED.family[1] - 5 });
    __test.applyRowFill(/** @type {HTMLElement} */ (/** @type {unknown} */ (all.grid)));
    nodeAssert.equal(fill3.shown(), 0, 'ohne zugeteilte Hoehe keine Zusatzzeile');
  } finally {
    /** @type {any} */ (globalThis).getComputedStyle = vorher;
  }
});

/* Die Zusatzzeilen fragen nie zurueck: gezeigt wird, was die Packung zuteilt,
 * ohne Layout zu lesen und ohne die Spanne der Kachel zu aendern - sonst
 * liesse das Zeigen die Kachel wachsen, und die naechste Packung teilte ihr
 * mehr zu. Versteckt sind sie, bis applyRowFill sie zeigt; "+N weitere" geht,
 * wenn alles steht. Dass die Belohnungen ueber dieselbe Mechanik fuellen, haelt
 * test:dashboard-rewards ("Groessen: die Kachel entscheidet, wie viel davon steht"). */
test('U14: die Zusatzzeilen fragen nie zurueck - kein Layout-Lesen, keine eigene Spanne, versteckt bis applyRowFill sie zeigt', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  /** @type {string[]} */
  const log = [];
  const stub = stubGrid(GRID_SEED, { log: /** @type {any} */ (log) });
  const rewards = /** @type {any} */ (stub.tiles.find((t) => t.dataset.widgetId === 'rewards'));
  const own = GRID_SEED.rewards[1] - 5;
  const fill = fillTile(rewards, { steps: [own + 14, own + 27, own + 40], rest: 5, spanRows: own });
  // Jede Zeile meldet, was an ihr gelesen wird: Layout gibt es an ihr nicht.
  /** @type {Set<string>} */
  const touched = new Set();
  const watched = fill.zeilen.map((row) => new Proxy(row, { get(target, key) { touched.add(String(key)); return Reflect.get(target, key); } }));
  for (const key of ['offsetHeight', 'offsetWidth', 'offsetTop', 'clientHeight', 'clientWidth', 'scrollHeight', 'getBoundingClientRect']) {
    Object.defineProperty(rewards, key, { get() { touched.add(`Kachel.${key}`); return undefined; }, configurable: true });
  }
  const rowsOf = rewards.querySelectorAll;
  rewards.querySelectorAll = (/** @type {string} */ sel) => (sel === '[data-fill-row]' ? watched : rowsOf(sel));
  const vorher = globalThis.getComputedStyle;
  /** @type {any} */ (globalThis).getComputedStyle = stub.style;
  log.length = 0;
  try {
    __test.applyRowFill(/** @type {HTMLElement} */ (/** @type {unknown} */ (stub.grid)));
  } finally {
    /** @type {any} */ (globalThis).getComputedStyle = vorher;
  }
  nodeAssert.ok(fill.shown() > 0, 'Reichweite: die gestreckte Kachel zeigt Zusatzzeilen');
  nodeAssert.deepEqual([...touched].filter((key) => key !== 'toggleAttribute'), [], 'an den Zeilen wird nichts gelesen, nur geschaltet');
  nodeAssert.equal(log.slice(log.indexOf('write')).filter((e) => e === 'read').length, 0, 'kein Lesen nach dem ersten Schreiben');
  nodeAssert.equal(rewards.dataset.spanRows, String(own), 'die gemeldete Hoehe der Kachel bleibt die ohne Zusatzzeilen');
  nodeAssert.ok(!rewards.style.props.has('--tile-rows'), 'und keine eigene Spanne');

  // Im gezeichneten Markup einer Kachel mit Zusatzzeilen: versteckt, bis eine
  // Zeile `data-fill-on` traegt; "+N weitere" geht mit `data-fill-gone`.
  const dash = await import('../public/pages/dashboard/index.ts');
  const birthdays = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, name: `B${i}`, days_until: i + 1, next_birthday: '2027-01-01' }));
  const tileHtml = markupOf(__test.renderWidgetWrapper(/** @type {WidgetConfig} */ ({ id: 'birthdays', visible: true, order: 0, size: '1x1' }), dash.renderUpcomingBirthdays(birthdays, '1x1', 8), {}));
  nodeAssert.match(tileHtml, /data-fill-row/, 'Reichweite: die Kachel traegt Zusatzzeilen');
  const tree = overviewMarkup(tileHtml.replace('data-fill-row', 'data-fill-row data-fill-on'));
  const [shown, hidden] = select(tree, '[data-fill-row]');
  const more = elementOf(tree, '[data-fill-more]');
  const gone = elementOf(overviewMarkup(tileHtml.replace('data-fill-more', 'data-fill-more data-fill-gone')), '[data-fill-more]');
  for (const width of [390, 1440]) {
    nodeAssert.equal(DASH.value(hidden, 'display', { env: { viewport: width } }), 'none', `${width}px: eine Zusatzzeile steht erst, wenn applyRowFill sie zeigt`);
    nodeAssert.notEqual(DASH.value(shown, 'display', { env: { viewport: width } }), 'none', `${width}px: eine gezeigte Zusatzzeile steht`);
    nodeAssert.notEqual(DASH.value(more, 'display', { env: { viewport: width } }), 'none', `${width}px: "+N weitere" steht, solange etwas fehlt`);
    nodeAssert.equal(DASH.value(gone, 'display', { env: { viewport: width } }), 'none', `${width}px: "+N weitere" geht, wenn alles steht`);
  }
});

test('U1 b: jede Kachel meldet ihre Hoehe - fuer jede Groesse, damit der Hinweis Groessen probieren kann', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const cfg = widgets.WIDGET_IDS.map((id, i) => ({ id, visible: true, order: i, size: widgets.defaultWidgetSize(id) }));
  const html = markupOf(__test.renderDashboardLayout(cfg, {
    urgentTasks: [], upcomingEvents: [], todayMeals: [], shoppingLists: [], pantryExpiring: { items: [] }, birthdays: [],
    countdowns: [{ id: 1, title: 'x', date: '2027-01-01', days_until: 30, source: 'task' }], budget: {}, rewards: {}, health: {},
    fasting: { active: null }, nutrition: { target: null }, housekeeping: {}, schedule: { entries: [], hasTypes: false },
    waste: { items: [] }, users: /** @type {OverviewMember[]} */ ([{ id: 1, display_name: 'A' }, { id: 2, display_name: 'B' }]), pinnedNotes: [], quicklinks: [],
  }, null, 'EUR'));
  const wrappers = [...html.matchAll(/<div class="widget-wrapper [^"]*"\s+data-widget-id="([^"]+)"([^>]*)>/g)];
  nodeAssert.ok(wrappers.length > 10, `Vorbedingung: Kacheln gezeichnet (${wrappers.length})`);
  for (const [, id, attrs] of wrappers) {
    nodeAssert.match(attrs, /data-span-rows="\d+"/, `${id} meldet keine Hoehe`);
    nodeAssert.match(attrs, /style="--tile-rows: \d+"/, `${id}: der Rahmen setzt --tile-rows`);
    for (const p of widgets.WIDGET_SIZE_PRESETS) nodeAssert.match(attrs, new RegExp(`data-span-sizes="[^"]*${p.value}:\\d+`), `${id}: Hoehe als ${p.value}`);
  }
});

/* Die Hoehe, die eine Kachel fuer eine ANDERE Groesse ansagt (`data-span-sizes`,
 * fuer den Lueckenhinweis), ist die, die sie in dieser Groesse meldet. */
test('U1 b: data-span-sizes sagt je Groesse dieselbe Hoehe, die die Kachel dort meldet', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  global.window ??= { yuvomi: null };
  const items = (n, f) => Array.from({ length: n }, (_, i) => f(i));
  const data = {
    urgentTasks: items(7, (i) => ({ id: i + 1, title: `T${i}`, priority: 'none', status: 'open', assigned_users: [] })), openTaskCount: 9,
    birthdays: items(8, (i) => ({ id: i + 1, name: `B${i}`, days_until: i + 1, next_birthday: '2027-01-01' })), birthdayTotal: 8,
    pinnedNotes: items(6, (i) => ({ id: i + 1, title: i % 2 ? `N${i}` : '', content: 'x', categories: [] })), notesTotal: 8,
    budget: { entryCount: 4, income: 3000, expenses: 1200, balance: 1800, topExpenses: items(3, (i) => ({ category: `c${i}`, amount: 100 })) },
    users: items(3, (i) => ({ id: i + 1, display_name: `U${i}` })),
    todayMeals: [], shoppingLists: [{ id: 1, name: 'Wochenmarkt', open_count: 9, total_count: 12, items: items(6, (i) => ({ name: `A${i}` })) }],
    pantryExpiring: { items: items(4, (i) => ({ name: `P${i}`, days_left: i })), total: 6 },
  };
  const ids = ['tasks', 'birthdays', 'notes', 'budget', 'family', 'meals', 'shopping', 'pantry', 'clock'];
  const cfg = ids.map((id, i) => ({ id, visible: true, order: i, size: '1x1' }));
  const spuren = (html) => Number(/data-span-rows="(\d+)"/.exec(html)?.[1]);
  for (const id of ids) {
    const render = (size) => markupOf(__test.dashboardTileRenderers(cfg, data, null, 'EUR')[id](size, {}));
    const angesagt = Object.fromEntries((/data-span-sizes="([^"]*)"/.exec(render('1x1'))?.[1] ?? '').split(',').map((e) => e.split(':')).map(([k, v]) => [k, Number(v)]));
    for (const size of ['1x1', '2x1', '1x2', '2x2']) {
      nodeAssert.equal(angesagt[size], spuren(render(size)), `${id}: ${size} angesagt = gemeldet`);
    }
  }
});

/* DW-P2-4: DIE HOEHE JEDER KACHEL REIST MIT. Kacheln ausser Sicht stehen bis
 * zum Rendern mit ihrem Platzhalter da (content-visibility); `auto` merkt sich
 * die echte Hoehe nur am selben Knoten. Ohne die mitgenommene Hoehe stand nach
 * dem Zurueck der wiederhergestellte Scrollstand gemessen 387px neben der
 * Kachel von vorher (390x844, alle Widgets). */
test('DW-P2-4: die gemeldete Hoehe einer Kachel steht beim naechsten Aufbau als Platzhalter an ihr', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const saved = { window: Object.getOwnPropertyDescriptor(globalThis, 'window'), RO: Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver') };
  let callback = null;
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { innerWidth: 390 } });
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, writable: true, value: class { constructor(cb) { callback = cb; } observe() {} disconnect() {} } });
  const wrapper = (id) => { const props = new Map(); return { dataset: { widgetId: id }, isConnected: true, style: { setProperty: (k, v) => props.set(k, v) }, props }; };
  try {
    const old = [wrapper('family'), wrapper('notes')];
    __test.watchTileSizes(/** @type {HTMLElement} */ (/** @type {unknown} */ ({ querySelectorAll: () => old })));
    callback(old.map((target, i) => ({ target, borderBoxSize: [{ blockSize: [166.4, 406][i] }] })));
    const fresh = [wrapper('family'), wrapper('notes'), wrapper('clock')];
    __test.carryTileSizes(/** @type {ParentNode} */ (/** @type {unknown} */ ({ querySelectorAll: () => fresh })), 390);
    nodeAssert.deepEqual(fresh.map((w) => w.props.get('--tile-block-size') ?? null), ['166px', '406px', null]);
    const other = [wrapper('family')];
    __test.carryTileSizes(/** @type {ParentNode} */ (/** @type {unknown} */ ({ querySelectorAll: () => other })), 1440);
    nodeAssert.equal(other[0].props.size, 0, 'eine andere Fensterbreite hat ihre eigenen Hoehen');
  } finally {
    for (const [name, desc] of [['window', saved.window], ['ResizeObserver', saved.RO]]) {
      if (desc) Object.defineProperty(globalThis, name, desc);
      else delete globalThis[name];
    }
  }
});

// --------------------------------------------------------
// R21 (Critique 2026-10-21, D5): die Uebersicht als Briefing.
// Geld-Kacheln ab Werk aus, das Raster ohne Loch bei drei und vier Spalten,
// und auf dem Telefon so viele Programmzeilen, wie in den ersten Schirm passen.
// --------------------------------------------------------

test('R21 D5: der Saldo steht ab Werk nirgends - Budget-Widget aus, keine Saldo-Kachel', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  nodeAssert.equal(widgets.defaultWidgetVisible('budget'), false, 'das Budget-Widget ist ein Opt-in');
  nodeAssert.equal(widgets.DEFAULT_WIDGET_CONFIG.find((w) => w.id === 'budget').visible, false);
  nodeAssert.ok(!__test.METRIC_TILE_ORDER.includes('budget'), 'und die Kennzahlreihe rueckt den Saldo nicht nach');
  // Keine Migration: ein gespeichertes Layout mit eingeblendetem Budget bleibt so.
  const saved = widgets.normalizeDashboardConfig([{ id: 'budget', visible: true, order: 0, size: '1x2' }]);
  nodeAssert.equal(saved.find((w) => w.id === 'budget').visible, true, 'gespeichert bleibt gespeichert');
});

const beforePhoneProgram = pendingTests.slice();
test('R21 D5: auf dem Telefon zeigt das Blatt so viele Zeilen, wie in den ersten Schirm passen', async () => {
  await Promise.allSettled(beforePhoneProgram);
  const { __test } = await import('../public/pages/dashboard/index.ts');
  nodeAssert.equal(typeof __test.programRowsThatFit, 'function', 'programRowsThatFit fehlt');
  // Gemessen 390x844: erste Zeile bei y226, Zeilen 64px, "+N weitere" 48px,
  // Kapsel ab y772 (minus 8px Luft). Neun Punkte an diesem Tag.
  const phone = { fold: 764, rowsTop: 226, rowHeight: 64, trailing: 48, total: 9 };
  nodeAssert.equal(__test.programRowsThatFit(phone), 7, 'sieben von neun statt zwei');
  nodeAssert.equal(__test.programRowsThatFit({ ...phone, total: 5 }), 5, 'was ganz passt, steht ganz - ohne "+N weitere"');
  nodeAssert.equal(__test.programRowsThatFit({ ...phone, fold: 420 }), __test.PROGRAM_ROW_CAP_PHONE,
    'auf einem sehr kleinen Schirm bleiben die zwei Zeilen als Untergrenze');
  // Verdrahtet: der Aufbau misst das Blatt im selben Task wie das Zeichnen,
  // nach den Zeichen (gemessen wird, was man sieht) und vor jeder weiteren
  // Verdrahtung, und zeichnet nur das Blatt mit dem gemessenen Deckel neu.
  // Der naechste Aufbau zeichnet gleich mit diesem Deckel. Die Geometrie ist
  // die gemessene von oben (390x844: Kapsel ab y772, erste Zeile y226, 64px,
  // "+N weitere" 48px); die Fensterhoehe 811 hat nur dieser Fall.
  const { toLocalDateKey: dayKey } = await import('../public/shared/date.ts');
  const data = { urgentTasks: Array.from({ length: 9 }, (_, i) => ({ id: i + 1, title: `T${i}`, priority: 'none', status: 'open', due_date: dayKey(new Date()), assigned_users: [] })), upcomingEvents: [] };
  /** @type {string[]} */
  const log = [];
  let sheet = '';
  const attr = (/** @type {string} */ name) => /** @type {RegExpExecArray} */ (/<section [^>]*\bclass="today-cockpit"[^>]*>/.exec(sheet))?.[0].match(new RegExp(`${name}="([^"]*)"`))?.[1];
  const rect = (/** @type {number} */ top, /** @type {number} */ height) => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0 });
  const section = element({
    querySelector: (/** @type {string} */ sel) => (sel.startsWith('.today-cockpit__rows') ? rows : null),
    getBoundingClientRect: () => rect(226, Number(attr('data-program-cap')) * 64 + 48),
    // Das neue Blatt zeichnet replaceProgramSheet hinter das alte (draw(old, sheet, 'afterend')).
    ownerDocument: litDocument,
    /** @param {any[]} nodes */ after(...nodes) { sheet = nodesMarkup(nodes); log.push(`sheet ${attr('data-program-cap')}`); },
  });
  // Die Daten des Blatts stehen in seinem Markup (data-program-*), wie im Browser.
  Object.defineProperty(section, 'dataset', { get: () => ({ programCap: attr('data-program-cap'), programTotal: attr('data-program-total'), todayStage: attr('data-today-stage') }) });
  const rows = element({
    querySelector: () => element({ getBoundingClientRect: () => rect(226, 64) }),
    getBoundingClientRect: () => rect(226, Number(attr('data-program-cap')) * 64),
  });
  const getComputedStyle = () => ({ gridTemplateColumns: 'none', getPropertyValue: (/** @type {string} */ name) => (name === '--space-2' ? '8px' : '') });
  await withStage({ ...OVERVIEW_STAGE, globals: { getComputedStyle } }, async () => {
    Object.assign(globalThis.window, {
      innerWidth: 390, innerHeight: 811,
      matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
      lucide: { createIcons: () => log.push('icons') },
    });
    globalThis.document.querySelector = (/** @type {string} */ sel) => (sel === '.nav-bottom__items' ? element({ getBoundingClientRect: () => rect(772, 72) }) : null);
    const { ses, shell, html } = await overviewSession({ steps: ['draw', 'grid'], data, glanceVisible: true });
    shell.querySelector = (/** @type {string} */ sel) => (sel.startsWith('.today-cockpit') && sheet ? section : null);
    const insert = shell.insertAdjacentHTML;
    shell.insertAdjacentHTML = (/** @type {string} */ where, /** @type {string} */ markup) => { insert(where, markup); sheet = markup; };
    const replace = shell.replaceChildren;
    shell.replaceChildren = (/** @type {any[]} */ ...nodes) => { const drawn = nodesMarkup(nodes); replace.apply(shell, nodes); if (nodes.length) sheet = drawn; };
    const wireRowFill = ses.wireRowFill;
    ses.wireRowFill = () => { log.push('fill'); wireRowFill(); };
    ses.wireDashboardEditMode = () => {};
    ses.rebuildDashboard([]);
    nodeAssert.match(html(), /data-program-cap="2"/, 'Reichweite: gezeichnet wird zuerst mit dem Deckel von zwei');
    nodeAssert.deepEqual(log.slice(0, 4), ['icons', 'sheet 7', 'icons', 'fill'],
      `rebuildDashboard misst nach den Zeichen, zeichnet das Blatt mit sieben Zeilen neu, und erst dann geht es weiter (${log.join(', ')})`);
    nodeAssert.equal(attr('data-program-cap'), '7', 'sieben von neun statt zwei');
    log.length = 0;
    sheet = '';
    ses.rebuildDashboard([]);
    nodeAssert.equal(attr('data-program-cap'), '7', 'der naechste Aufbau zeichnet gleich mit dem gemessenen Deckel');
    nodeAssert.ok(!log.some((e) => e.startsWith('sheet')), 'und muss das Blatt nicht noch einmal tauschen');
  });
});

test('R21 S7: die Einkaufszeile unter dem Programm zaehlt mit - nichts rutscht hinter die Kapsel', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  // Gemessen 390x844 vor dem Fix: acht Zeilen (Unterkante 744 von 764) passten,
  // die Einkaufszeile darunter stand bei 744-809 halb hinter der Kapsel.
  const day = { fold: 764, rowsTop: 226, rowHeight: 64, trailing: 65, total: 8, rest: 65 };
  const cap = __test.programRowsThatFit(day);
  nodeAssert.ok(cap < 8, `acht Zeilen plus Einkaufszeile passen nicht in 538px (gezeigt: ${cap})`);
  nodeAssert.ok(day.rowsTop + cap * day.rowHeight + day.trailing <= day.fold, 'die Zeilen samt "+N weitere" enden ueber dem Falz');
  nodeAssert.equal(__test.programRowsThatFit({ ...day, fold: 900 }), 8, 'mit Platz fuer alles steht alles');
});

const beforePhoneRefit = pendingTests.slice();
test('R21 S7: das Heute-Blatt misst nach Drehung und Fensterhoehe neu', async () => {
  await Promise.allSettled(beforePhoneRefit);
  const { __test } = await import('../public/pages/dashboard/index.ts');
  nodeAssert.equal(typeof __test.createPhoneProgramFit, 'function', 'createPhoneProgramFit fehlt');
  const listeners = {};
  const frames = [];
  const win = {
    addEventListener: (type, fn) => { listeners[type] = fn; },
    requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
    cancelAnimationFrame: () => {},
  };
  const controller = new AbortController();
  const calls = [];
  __test.createPhoneProgramFit(/** @type {Window} */ (/** @type {unknown} */ (win)), controller.signal, (crossed) => calls.push(crossed));
  nodeAssert.equal(typeof listeners.resize, 'function', 'kein resize-Lauscher');
  listeners.resize(); listeners.resize();
  nodeAssert.equal(frames.length, 1, 'mehrere Ereignisse eines Bildes werden gebuendelt');
  frames[0]();
  nodeAssert.deepEqual(calls, [false], 'nach dem Bild wird nachgemessen');
  // Verdrahtet: der Aufbau der Seite (phase3) haengt das Nachmessen an den
  // Neuaufbau - ein Wechsel der Buehne baut neu, dieselbe Buehne ohne neuen
  // Deckel nicht, und im Anpassen-Modus baut nichts neu.
  const { phase3 } = await import('../public/pages/dashboard/session/start.ts');
  /** @type {Function[]} */
  const pending = [];
  let tileStage = 'phone';
  await withStage(OVERVIEW_STAGE, async () => {
    Object.assign(globalThis.window, {
      requestAnimationFrame: (/** @type {Function} */ fn) => pending.push(fn),
      document: element({ querySelector: (/** @type {string} */ sel) => (sel === '#dashboard-widget-grid' ? { dataset: { tileStage } } : null) }),
    });
    const { ses, abort } = await overviewSession();
    /** @type {string[]} */
    const log = [];
    ses.rebuildDashboard = () => log.push('rebuild');
    phase3(ses);
    nodeAssert.deepEqual(log, ['rebuild'], 'Reichweite: phase3 baut die Flaeche');
    const resize = () => {
      log.length = 0;
      for (const fn of /** @type {any} */ (globalThis.window).listeners.get('resize') ?? []) fn();
      pending.splice(0).forEach((fn) => fn());
      return [...log];
    };
    nodeAssert.deepEqual(resize(), ['rebuild'], 'am Telefon gezeichnet, jetzt breit: die Seite baut neu');
    tileStage = 'wide';
    nodeAssert.deepEqual(resize(), [], 'dieselbe Buehne und kein neuer Deckel: kein Neuaufbau');
    tileStage = 'phone';
    ses.isCustomizing = true;
    nodeAssert.deepEqual(resize(), [], 'im Anpassen-Modus baut das Drehen nicht neu');
    ses.isCustomizing = false;
    abort();
    nodeAssert.deepEqual(resize(), [], 'nach dem Verlassen der Seite nichts mehr');
  });
});


test('isUserOrderedConfig gibt es nicht mehr - das Raster schaltet nach keiner Reihenfolge um', () => {
  // Gegenprobe zur Entscheidung vom 2026-09-23 (immer dicht): ein Aufrufer,
  // der die Unterscheidung zurueckholen wollte, faende sie hier nicht mehr.
  assert(!('isUserOrderedConfig' in widgets), 'isUserOrderedConfig ist zurueck');
});

test('Widget-Merge: gespeicherte Reihenfolge gewinnt ueber die Array-Position', () => {
  // `order` und Array-Position koennen auseinanderlaufen; eingefuegt wird an
  // einer Position, also muss vorher sortiert sein.
  const gemischt = widgets.DEFAULT_WIDGET_CONFIG
    .filter((w) => w.id !== 'notes')
    .map((w, i) => ({ ...w, order: i }))
    .reverse();
  const merged = widgets.normalizeDashboardConfig(gemischt).map((w) => w.id);
  assert(merged.join(',') === widgets.WIDGET_IDS.join(','),
    `Array-Position statt order gelesen: ${merged.join(',')}`);
});

test('Widget-Merge: Groesse und Sichtbarkeit eines Bestandseintrags bleiben unberuehrt', () => {
  const gespeichert = widgets.DEFAULT_WIDGET_CONFIG
    .filter((w) => w.id !== 'metrics')
    .map((w) => ({ ...w, visible: w.id === 'tasks' ? true : w.visible, size: w.id === 'tasks' ? '2x2' : w.size }));
  const merged = widgets.normalizeDashboardConfig(gespeichert);
  const tasks = merged.find((w) => w.id === 'tasks');
  assert(tasks.size === '2x2' && tasks.visible === true, 'gespeicherte Groesse/Sichtbarkeit ueberschrieben');
  // Der Neuzugang erbt dagegen seinen Default - Opt-in-Module erscheinen nicht ungefragt.
  const health = widgets.normalizeDashboardConfig(layoutOhne('health')).find((w) => w.id === 'health');
  assert(health.visible === false, 'ein neu ergaenztes Opt-in-Widget kam sichtbar herein');
});

// --------------------------------------------------------
// Kennzahlreihe: sie zeigt, was sonst NIRGENDS steht
//
// Anlass (Critique 2026-08-13, P1): im Standard-Layout waren alle vier Kacheln
// Echos. „2.504 EUR Saldo" stand 800px neben dem Budget-Widget mit derselben
// Zahl, „17 Tage / Tante Claire Becker" ueber dem Geburtstage-Widget mit
// demselben Namen, „23 Artikel" und „4 ueberfaellig" in den Cockpit-Zeilen.
// PRODUCT.md fuehrt das „ueberlastete Feature-Dashboard" als Anti-Referenz.
//
// GEPRUEFT WIRD DIE AUSWAHL, NICHT DAS MARKUP: was die Reihe zeigt, ist die
// Zusage - dass sie es in einem <a> zeigt, ist ihre Form.
// --------------------------------------------------------

const METRIC_DATA = {
  openTaskCount: 5, overdueTaskCount: 2,
  shoppingOpenCount: 23, shoppingOpenLists: 2,
  budget: { entryCount: 9, balance: 2504, income: 3000 },
  birthdays: [{ name: 'Tante Claire', days_until: 17 }],
  todayMeals: [{ title: 'Suppe' }],
  // `pinnedNotes` ist die VORSCHAU (gepinnt zuerst, dann aktuellste, drei
  // Stueck) - die Zahl der gepinnten steht daneben, weil die Liste nicht
  // filtert. Die Vorlage fuehrt beides, sonst prueft sie eine Nutzlast, die es
  // so nicht gibt (Codex-Review zu PR #754).
  pinnedNotes: [{ title: 'Urlaub', pinned: 1 }],
  pinnedNotesCount: 1,
  rewards: { view: 'self', me: 1, standings: [{ id: 1, display_name: 'Leo', balance: 60 }], catalog: [] },
  health: { hasMeds: true, dosesTotal: 3, dosesTaken: 1, dosesSkipped: 0, nextDose: { name: 'Vitamin D3' }, lowStockCount: 0 },
  housekeeping: { configured: true, visitsThisMonth: 4, present: true },
};

test('Kennzahlreihe wiederholt nicht, was das Cockpit schon sagt', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const ids = __test.selectMetricTiles(METRIC_DATA, 'EUR', new Set()).map((t) => t.id);
  for (const covered of ['tasks', 'calendar', 'shopping', 'meals']) {
    assert(!ids.includes(covered),
      `„${covered}" wird vom Cockpit schon zusammengefasst und gehoert nicht zusaetzlich in die Reihe`);
  }
  assert(ids.length >= 2, 'ohne sichtbare Widgets muss die Reihe etwas zu zeigen haben');
});

test('Kennzahlreihe wiederholt nicht, was ein sichtbares Widget schon sagt', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const ohne = __test.selectMetricTiles(METRIC_DATA, 'EUR', new Set()).map((t) => t.id);
  assert(ohne.includes('birthdays'), 'ohne Geburtstage-Widget gehoert die Geburtstagskachel in die Reihe');
  // R21 (D5): der Saldo steht nie in der Reihe - auch nicht, wenn das
  // Budget-Widget fehlt, und das ist seit R21 die Vorgabe.
  assert(!ohne.includes('budget'), 'kein Kontostand in der Kennzahlreihe');

  const mit = __test.selectMetricTiles(METRIC_DATA, 'EUR', new Set(['birthdays'])).map((t) => t.id);
  assert(!mit.includes('birthdays'), 'neben einem sichtbaren Geburtstage-Widget ist die Kachel dessen Echo');

  // ES IST EIN FILTER, KEINE ZWEITE LISTE: wer ein Widget ausblendet, bekommt
  // dessen Kachel zurueck. Ohne diese Gegenrichtung waere ein Guard gruen, der
  // die Reihe schlicht leert.
  //
  // NICHT UEBER DIE LAENGE - das war die erste Fassung und die falsche Frage:
  // `slice(0, METRIC_TILE_COUNT)` deckelt beide Mengen auf vier, also sind sie
  // gleich lang, obwohl sich ihr Inhalt unterscheidet. Die Zusage ist, dass der
  // Filter AUSTAUSCHT statt zu leeren.
  assert(mit.length === ohne.length,
    'faellt ein Kandidat weg, rueckt der naechste nach - die Reihe wird nicht kuerzer');
  assert(mit.some((id) => !ohne.includes(id)),
    'und der Nachrueckende ist einer, der vorher nicht dran war');
});

// #3703: der Zyklus-Slice fragt mit der eigenen user_id, sonst liefert die
// Route auch Perioden, die ein anderes Mitglied mit visibility: family
// geteilt hat - ist eine geteilte neuer als die eigene, zaehlt die Kachel von
// ihr statt von der eigenen (wie #3501 in Health). Beide Faelle in EINEM
// test(), nacheinander statt nebenlaeufig - zwei withStage({ globals:
// { __apiStub } }) gleichzeitig ueberschreiben sich sonst gegenseitig.
test('#3703: ensureCycleSlice fragt /health/cycle/periods mit der eigenen user_id, oder gar nicht ohne sie', async () => {
  /** @type {string[]} */
  let asked = [];
  const __apiStub = { get: async (/** @type {string} */ path) => { asked.push(path); return { data: [] }; } };
  await withStage({ ...OVERVIEW_STAGE, globals: { __apiStub } }, async () => {
    const { ses } = await overviewSession({ steps: ['slices'], user: { id: 7, role: 'member', display_name: 'Lea' } });
    await ses.ensureCycleSlice();
    const periodsCall = asked.find((path) => path.startsWith('/health/cycle/periods'));
    nodeAssert.equal(periodsCall, '/health/cycle/periods?user_id=7');
    nodeAssert.deepEqual(ses.data.cycle, { periods: [], settings: [] });
  });

  asked = [];
  await withStage({ ...OVERVIEW_STAGE, globals: { __apiStub } }, async () => {
    const { ses } = await overviewSession({ steps: ['slices'], user: null });
    await ses.ensureCycleSlice();
    nodeAssert.deepEqual(asked, [], 'ohne bekannte eigene Id wird nichts gefragt');
    nodeAssert.equal(ses.data.cycle, null);
  });
});

// --------------------------------------------------------
// Schedule-Widget: Verdrahtung (Schedule v2)
// ANLASS: der Zyklus-Slice hat zwei Stellen, an denen `data` bei einem
// Refresh ersetzt wird (reloadIfQueryChanged, refreshDashboardData), und BEIDE
// muessen den eigenen Slice mitnehmen - sonst blitzt die Kachel bei jedem
// stillen 15-Minuten-Refresh kurz auf ihren Leerzustand zurueck. Der
// Schedule-Slice teilt sich denselben Mechanismus (ein eigener Slice, den
// /dashboard nie mitliefert, weil er - anders als bei cycle - keine
// Owner-Beschraenkung braucht) und denselben Zweiteiler.
// --------------------------------------------------------

// M-6a/M-6b: a plain `fresh.schedule = data.schedule;` carry-over is still
// present TWICE in the file (once per refresh site) - a bare count-of-two
// guard stays green even if refreshDashboardData() regressed back to pure
// carry-over, since the literal line still exists there too, just preceded by
// nothing. This guard instead pins WHICH mechanism each site uses:
// reloadIfQueryChanged() (fires only on a filter change) still carries the
// slice over unchanged like cycle, but refreshDashboardData() (the 15-minute
// silent/background tick) must reset-and-reload it first - "who's on duty
// today" is a moving target across both a 15-minute tick and a midnight
// rollover on a wall-mounted tablet, unlike the owner-only, privacy-gated
// cycle slice.
const beforeScheduleRefresh = pendingTests.slice();
test('das Schedule-Widget wird an der periodischen Refresh-Stelle zurueckgesetzt und neu geladen, nicht nur uebernommen wie an der query-getriebenen Stelle', async () => {
  await Promise.allSettled(beforeScheduleRefresh);
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const { isWidgetModuleEnabled } = await import('../public/pages/dashboard/widgets.ts');
  const users = ['Anna', 'Ben', 'Cara', 'Dax', 'Emi', 'Finn'].map((name, i) => ({ id: i + 1, display_name: name }));
  const schedule = { hasTypes: true, entries: users.map((u) => ({ user_id: u.id, shift_type: { id: 1, name: 'Frueh', short_code: 'F', color: '#6C3AED' } })) };
  const cfg = [{ id: 'schedule', visible: true, order: 0, size: '1x2' }];
  /** @type {string[]} */
  const asked = [];
  const __apiStub = { get: async (/** @type {string} */ path) => { asked.push(path); return path.startsWith('/dashboard') ? { urgentTasks: [] } : { data: [] }; } };
  await withStage({ ...OVERVIEW_STAGE, globals: { __apiStub } }, async () => {
    // Die Kachel haengt am Dienstplan-Modul: ist es aus, steht sie nicht.
    nodeAssert.equal(isWidgetModuleEnabled('schedule'), true, 'Reichweite: mit Dienstplan steht die Kachel');
    globalThis.window.yuvomi.isModuleDisabled = (/** @type {string} */ mod) => mod === 'schedule';
    nodeAssert.equal(isWidgetModuleEnabled('schedule'), false, 'MODULE_FOR_WIDGET kennt das Modul hinter dem Widget nicht');
    globalThis.window.yuvomi.isModuleDisabled = () => false;
    // Die Kachel bekommt ihre Groesse durchgereicht (PR #930 review).
    const renderers = __test.dashboardTileRenderers(/** @type {WidgetConfig[]} */ (cfg), /** @type {any} */ ({ schedule, users }), null, 'EUR');
    for (const size of ['1x1', '1x2']) {
      nodeAssert.equal(markupOf(renderers.schedule(size, {})), markupOf(__test.renderScheduleWidget(schedule, users, size)), `die Kachel zeichnet in ${size}`);
    }
    nodeAssert.notEqual(markupOf(renderers.schedule('1x1', {})), markupOf(renderers.schedule('1x2', {})), 'Reichweite: die Groesse aendert, was steht');

    const OLD = { hasTypes: true, entries: [], tag: 'alt' };
    const NEW = { hasTypes: true, entries: [], tag: 'neu' };
    const { ses } = await overviewSession({ steps: ['slices', 'refresh'], widgetConfig: cfg, data: { schedule: OLD } });
    /** @type {unknown[]} */
    const seen = [];
    ses.ensureScheduleSlice = async () => { seen.push(ses.data.schedule); ses.data.schedule = NEW; };
    ses.ensureCycleSlice = async () => {};
    ses.ensureWasteSlice = async () => {};
    ses.closeLeavingRows = async () => {};
    ses.rebuildDashboard = () => {};

    // Der stille 15-Minuten-Takt: "wer heute Dienst hat" wandert ueber den
    // Takt und ueber Mitternacht. Der gemerkte Slice wird VOR dem Neuladen
    // geleert (sonst kehrt ensureScheduleSlice() an seinem eigenen "schon
    // geladen" um), neu geladen und erst DANACH in den neuen Stand uebernommen.
    await ses.refreshDashboardData();
    nodeAssert.ok(asked.some((path) => path.startsWith('/dashboard')), 'Reichweite: der Takt hat die Uebersicht neu gefragt');
    nodeAssert.deepEqual(seen, [undefined], 'der Takt leert den gemerkten Slice und laedt ihn neu - nicht nur weiterreichen');
    nodeAssert.equal(ses.data.schedule, NEW, 'der neu geladene Slice steht im neuen Stand');

    // Ein geaenderter Filter (reloadIfQueryChanged): kein Grund, den Slice neu zu holen - er reist mit.
    const KEEP = { hasTypes: true, entries: [], tag: 'mit' };
    ses.data.schedule = KEEP;
    seen.length = 0;
    asked.length = 0;
    await ses.reloadIfQueryChanged('?anderer=filter');
    nodeAssert.ok(asked.some((path) => path.startsWith('/dashboard')), 'Reichweite: der Filterwechsel hat die Uebersicht neu gefragt');
    nodeAssert.deepEqual(seen, [], 'reloadIfQueryChanged laedt den Slice nicht neu');
    nodeAssert.equal(ses.data.schedule, KEEP, 'reloadIfQueryChanged nimmt den alten Slice unveraendert mit');
  });
});

test('das Schedule-Widget ist in der Anpassen-Standardliste als Opt-in eingetragen', async () => {
  const widgets = await import('../public/utils/dashboard-widgets.ts');
  assert(widgets.WIDGET_IDS.includes('schedule'), 'WIDGET_IDS fehlt schedule');
  assert(widgets.DEFAULT_HIDDEN_WIDGETS.has('schedule'),
    'schedule muss wie rewards/health/housekeeping erst im Anpassen-Tray auftauchen, nicht ab Werk sichtbar sein');
});

// --------------------------------------------------------
// Schedule-Widget: Groessenklasse und Zeilendeckel (PR #930 review)
// ANLASS: `schedule` fiel durch defaultWidgetSize() auf 1x1, obwohl die
// Kachel eine Mitglieder-Liste ist (Avatar, Name, Schicht) wie `family` -
// gemessen rendert 1x1 218px, die Kachel selbst 318px, und zieht eine
// benachbarte Kachel in derselben Rasterzeile mit hoch. Zweiter Teil: der
// Renderer kannte gar keinen Zeilendeckel, `listRowCap` war die einzige
// Listenkachel ohne ihn - dieselbe Luecke, die #928 bei den Notizen schon
// hatte (renderPinnedNotes ist hier das Vorbild).
// --------------------------------------------------------

test('die Schedule-Kachel defaultet auf 1x2 wie family, nicht auf 1x1', async () => {
  const widgets = await import('../public/utils/dashboard-widgets.ts');
  nodeAssert.equal(widgets.defaultWidgetSize('schedule'), '1x2',
    'eine Mitglieder-Liste braucht Hoehe, nicht Breite (PR #930 review)');
});

test('Schedule-Widget: die Zeilenzahl kommt aus der Kachelgroesse, nicht aus der vollen Eintragsliste', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const users = ['Anna', 'Ben', 'Cara', 'Dax', 'Emi', 'Finn'].map((name, i) => ({ id: i + 1, display_name: name }));
  const type = { id: 1, name: 'Früh', short_code: 'F', color: '#6C3AED' };
  const schedule = {
    hasTypes: true,
    entries: users.map((u) => ({ user_id: u.id, shift_type: type })),
  };
  // Was ohne Streckung steht: Zusatzzeilen (U14, `data-fill-row`) zeigt erst applyRowFill.
  const zeilen = (html) => (html.match(/<div class="list-row schedule-widget-row"[^>]*>/g) || []).filter((tag) => !tag.includes('data-fill-row')).length;

  // Die hohe Kachel (1x2, ihr eigener Standard) zeigt fuenf von sechs Zeilen -
  // genau hier stand der Fehler: ohne Deckel waeren es alle sechs gewesen.
  nodeAssert.equal(zeilen(markupOf(__test.renderScheduleWidget(schedule, users, '1x2'))), 5,
    'die hohe Kachel muss bei fuenf Zeilen deckeln, nicht alle sechs zeigen');
  // Gegenprobe: die flache Kachel deckelt enger.
  nodeAssert.equal(zeilen(markupOf(__test.renderScheduleWidget(schedule, users, '1x1'))), 3,
    'die flache Kachel muss bei drei Zeilen deckeln');

  // Der Header zaehlt trotzdem ueber ALLE sechs - die ehrliche Zahl, unabhaengig
  // vom Zeilendeckel darunter (die Review nannte das ausdruecklich als
  // Bedingung: der Header darf nicht mitschneiden).
  const html = markupOf(__test.renderScheduleWidget(schedule, users, '1x1'));
  nodeAssert.match(html, /class="widget__badge">6</, 'der Header muss die volle Anzahl "on shift" zeigen, nicht die gedeckelte Zeilenzahl');
});

test('Schedule-Widget: der Zeilendeckel zeigt die Im-Dienst-Eintraege zuerst, nicht die ersten in API-Reihenfolge', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  // Sechs Mitglieder, `users ORDER BY id` - die zwei im Dienst (Emi, Finn)
  // haben bewusst die hoechsten ids, damit ein ungefilterter `slice(0, N)`
  // sie abschneiden wuerde (Review #930: Header zaehlt "2", jede sichtbare
  // Zeile zeigt "Freier Tag").
  const users = ['Anna', 'Ben', 'Cara', 'Dax', 'Emi', 'Finn'].map((name, i) => ({ id: i + 1, display_name: name }));
  const type = { id: 1, name: 'Früh', short_code: 'F', color: '#6C3AED' };
  const schedule = {
    hasTypes: true,
    entries: users.map((u) => ({ user_id: u.id, shift_type: ['Emi', 'Finn'].includes(u.display_name) ? type : null })),
  };

  const html = markupOf(__test.renderScheduleWidget(schedule, users, '1x1')); // deckelt bei 3 von 6
  nodeAssert.match(html, /class="widget__badge">2</, 'der Header muss 2 im Dienst zeigen');
  nodeAssert.match(html, /Emi/, 'Emi ist im Dienst und muss trotz Deckel sichtbar sein');
  nodeAssert.match(html, /Finn/, 'Finn ist im Dienst und muss trotz Deckel sichtbar sein');
});

// Eine Person mit einem Extra (Bereitschaft NEBEN einer regulaeren Schicht,
// server/routes/schedule-extras.js) traegt zwei Eintraege am selben Tag - die
// Ueberschrift zaehlt trotzdem PERSONEN ("wer arbeitet heute"), nicht
// Schicht-Zeilen, sonst wuerde genau diese Person doppelt gezaehlt.
test('markupOf(renderScheduleWidget()) zaehlt Personen, nicht Schicht-Eintraege, und begrenzt nur die sichtbaren Zeilen', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const users = [
    { id: 1, display_name: 'Alice' },
    { id: 2, display_name: 'Bob' },
    { id: 3, display_name: 'Carol' },
  ];
  const shiftType = { id: 1, name: 'Frueh', short_code: 'F', color: '#6C3AED' };
  const entries = [
    { user_id: 1, source: 'override', shift_type: shiftType },
    { user_id: 1, source: 'extra', shift_type: shiftType }, // dieselbe Person, zweiter Eintrag
    { user_id: 2, source: 'override', shift_type: shiftType },
    { user_id: 3, source: 'override', shift_type: shiftType },
  ];

  // Gezaehlt wird, was ohne Streckung steht (U14: Zusatzzeilen zeigt erst applyRowFill).
  const zeilen = (html) => (html.match(/<div class="list-row schedule-widget-row"[^>]*>/g) || []).filter((tag) => !tag.includes('data-fill-row')).length;
  const wide = markupOf(__test.renderScheduleWidget({ entries, hasTypes: true }, users, '1x2'));
  nodeAssert.match(wide, /widget__badge">3</, 'drei verschiedene Personen sind im Dienst, nicht vier Zeilen');
  // EINE ZEILE JE PERSON: Alice mit Schicht UND Extra ist eine Zeile.
  nodeAssert.equal(zeilen(wide), 3, 'auf 1x2 (Deckel 5) passen alle drei Personen');

  const narrow = markupOf(__test.renderScheduleWidget({ entries, hasTypes: true }, users, '1x1'));
  nodeAssert.match(narrow, /widget__badge">3</, 'die Kopfzahl bleibt der wahre Bestand, unabhaengig von der Kachelgroesse');
  nodeAssert.equal(zeilen(narrow), 3, 'auf 1x1 (Deckel 3) passen die drei Personen');
});

// Die Kachel "Schichtplan" - eine Zeile je Person mit "jetzt" und "danach".
test('Schedule-Widget: one row per person with now / next / done / free, the following lesson and the span', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const users = [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Mia' }, { id: 3, display_name: 'Sam' }, { id: 4, display_name: 'Kim' }];
  const early = { id: 1, name: 'Frueh', short_code: 'F', color: '#0891b2', start_time: '06:00', end_time: '14:00', fields: [{ id: 9, position: 0, show_in_overlay: 1 }] };
  const late = { id: 2, name: 'Spaet', short_code: 'S', color: '#c026d3', start_time: '14:00', end_time: '22:00', fields: [] };
  const lesson = (/** @type {any} */ id, /** @type {any} */ start_time, /** @type {any} */ end_time) => ({ id: 10 + id, name: `${id}. Stunde`, short_code: String(id), color: '#0e7490', start_time, end_time, fields: [{ id: 5, position: 0, show_in_overlay: 1 }, { id: 6, position: 1, show_in_overlay: 1 }] });
  const lessons = [['08:00', '08:45', 'Mathe', 'R12'], ['09:55', '10:40', 'Englisch', 'R7'], ['10:45', '11:30', 'Bio', 'R12']];
  const entries = [
    { user_id: 1, source: 'pattern', shift_type: early, field_values: { 9: '3B' } },
    ...lessons.map(([a, b, fach, raum], i) => ({ user_id: 2, source: 'pattern', shift_type: lesson(i + 1, a, b), field_values: { 5: fach, 6: raum } })),
    { user_id: 3, source: 'pattern', shift_type: late, field_values: {} },
    { user_id: 4, source: 'override', shift_type: null, field_values: {} },
  ];
  const rowOf = (/** @type {any} */ html, /** @type {any} */ name) => (html.split('<div class="list-row schedule-widget-row"').find((/** @type {any} */ chunk) => chunk.includes(`schedule-widget-row__name">${name}<`)) ?? '');
  const html = markupOf(__test.renderScheduleWidget({ entries, hasTypes: true, previous: [] }, users, '1x2', { hour: 10, minute: 0 }));
  const zeilen = (html.match(/<div class="list-row schedule-widget-row"/g) || []).length;
  nodeAssert.equal(zeilen, 4, 'one row per household member');
  nodeAssert.match(rowOf(html, 'Alex'), /<b>[^<]*<\/b> ?Frueh \u00b7 3B/, 'one entry: the type name, its fields as meta');
  nodeAssert.doesNotMatch(html, /schedule-widget-row__now/, 'no badge in the tile: the line already says "Jetzt"');
  nodeAssert.match(rowOf(html, 'Mia'), /Englisch \u00b7 R7/, 'a timetable day: the subject is the title, the room the meta');
  nodeAssert.match(rowOf(html, 'Mia'), /schedule-widget-row__sub">[^<]*3[^<]*\u00b7[^<]*schedule\.today\.then[^<]*Bio/, 'line 2: the count, the span and what comes next');
  nodeAssert.match(rowOf(html, 'Sam'), /<b>[^<]*schedule\.today\.from[^<]*<\/b> ?Spaet/, 'later: "from 14:00 Spaet"');
  nodeAssert.match(rowOf(html, 'Kim'), /Freier Tag|schedule\.freeDay/, 'a free marker reads as free');
  const evening = markupOf(__test.renderScheduleWidget({ entries, hasTypes: true, previous: [] }, users, '1x2', { hour: 23, minute: 0 }));
  nodeAssert.match(rowOf(evening, 'Alex'), /schedule\.today\.done/, 'everything over: done for today');
  // Eine Nachtschicht von gestern laeuft um 05:00 noch: "jetzt ... bis 06:00".
  const night = { id: 3, name: 'Nacht', short_code: 'N', color: '#2563eb', start_time: '22:00', end_time: '06:00', fields: [] };
  const morning = markupOf(__test.renderScheduleWidget({ entries: [{ user_id: 1, source: 'pattern', shift_type: early, field_values: {} }], hasTypes: true, previous: [{ user_id: 1, source: 'pattern', shift_type: night, field_values: {} }] }, users, '1x2', { hour: 5, minute: 0 }));
  nodeAssert.match(rowOf(morning, 'Alex'), /Nacht[^]*schedule\.mine\.until/, 'the night of yesterday is still running');
  nodeAssert.match(html, /data-route="\/schedule\/day\?visit=1"/, 'a row leads to the day, without changing the remembered view');
});

// Wer heute nur noch seine Nacht von gestern laeuft, steht in der Kachel.
test('Schedule-Widget: a person whose only shift is still running from yesterday has a row (night shift at 03:00, 24-h duty at 07:00)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const users = [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Mia' }];
  const night = { id: 3, name: 'Nachtdienst', short_code: 'N', color: '#2563eb', start_time: '22:00', end_time: '06:00', fields: [{ id: 9, position: 0, show_in_overlay: 1 }] };
  const duty = { id: 4, name: 'Dienst', short_code: '24', color: '#d97706', start_time: '08:00', end_time: '08:00', fields: [] };
  const rowOf = (/** @type {any} */ html, /** @type {any} */ name) => (html.split('<div class="list-row schedule-widget-row"').find((/** @type {any} */ chunk) => chunk.includes(`schedule-widget-row__name">${name}<`)) ?? '');
  const slice = (/** @type {any} */ previous) => ({ entries: [], previous, hasTypes: true });
  const afterNight = markupOf(__test.renderScheduleWidget(slice([{ user_id: 1, source: 'pattern', shift_type: night, field_values: { 9: 'ICU' } }]), users, '1x2', { hour: 3, minute: 0 }));
  nodeAssert.match(rowOf(afterNight, 'Alex'), /<b>[^<]*<\/b> ?Nachtdienst \u00b7 ICU[^]*schedule\.mine\.until/, 'running until 06:00');
  nodeAssert.match(afterNight, /widget__badge">1</, 'and counted as on shift');
  nodeAssert.doesNotMatch(afterNight, /widget--schedule[^>]*>[^]*schedule\.empty/, 'not the empty tile');
  const afterDuty = markupOf(__test.renderScheduleWidget(slice([{ user_id: 2, source: 'pattern', shift_type: duty, field_values: {} }]), users, '1x2', { hour: 7, minute: 0 }));
  nodeAssert.match(rowOf(afterDuty, 'Mia'), /<b>[^<]*<\/b> ?Dienst/, 'the 24-h duty of yesterday runs until 08:00');
  const later = markupOf(__test.renderScheduleWidget(slice([{ user_id: 1, source: 'pattern', shift_type: night, field_values: {} }]), users, '1x2', { hour: 9, minute: 0 }));
  nodeAssert.match(rowOf(later, 'Alex'), /schedule\.today\.done/, 'at 09:00 the night is over: done, like the day view');
});

// Stundenplan-Tag = mindestens zwei Rotationseintraege; sonst der Typname zuerst, die Anzeigewerte dahinter.
test('Schedule-Widget: a timetable day is named by the subject, a shift with an extra by the type names ("Jetzt Training - danach Nachtdienst - ICU"); only overlay fields are meta', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const users = [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Mia' }];
  const night = { id: 3, name: 'Nachtdienst', short_code: 'N', color: '#2563eb', start_time: '22:00', end_time: '06:00', fields: [{ id: 9, position: 0, show_in_overlay: 1 }, { id: 10, position: 1, show_in_overlay: 0 }] };
  const training = { id: 5, name: 'Training', short_code: 'T', color: '#d97706', start_time: '17:00', end_time: '18:00', fields: [] };
  const lesson = (/** @type {any} */ id, /** @type {any} */ start_time, /** @type {any} */ end_time) => ({ id: 20 + id, name: `${id}. Stunde`, short_code: String(id), color: '#0e7490', start_time, end_time, fields: [{ id: 5, position: 0, show_in_overlay: 1 }, { id: 6, position: 1, show_in_overlay: 1 }] });
  const entries = [
    { user_id: 1, source: 'pattern', shift_type: night, field_values: { 9: 'ICU', 10: 'geheim' } },
    { user_id: 1, source: 'extra', shift_type: training, field_values: {} },
    { user_id: 2, source: 'pattern', shift_type: lesson(1, '08:00', '08:45'), field_values: { 5: 'Mathe', 6: 'R12' } },
    { user_id: 2, source: 'pattern', shift_type: lesson(2, '09:55', '10:40'), field_values: { 5: 'Englisch', 6: 'R7' } },
  ];
  const rowOf = (/** @type {any} */ html, /** @type {any} */ name) => (html.split('<div class="list-row schedule-widget-row"').find((/** @type {any} */ chunk) => chunk.includes(`schedule-widget-row__name">${name}<`)) ?? '');
  const html = markupOf(__test.renderScheduleWidget({ entries, previous: [], hasTypes: true }, users, '1x2', { hour: 17, minute: 30 }));
  const alex = rowOf(html, 'Alex').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  nodeAssert.match(alex, /Training/, 'the running extra is named by its type');
  nodeAssert.match(alex, /schedule\.today\.then.*Nachtdienst \u00b7 ICU/, 'then: the type name first, the overlay value after it');
  nodeAssert.doesNotMatch(alex, /geheim/, 'a field without show_in_overlay is not on the tile');
  const mia = rowOf(markupOf(__test.renderScheduleWidget({ entries, previous: [], hasTypes: true }, users, '1x2', { hour: 10, minute: 0 })), 'Mia').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  nodeAssert.match(mia, /Englisch \u00b7 R7/, 'two rotation entries: the subject is the title');
  nodeAssert.doesNotMatch(mia, /2\. Stunde/, 'and not the type name');
});

// Vor dem Deckel stehen die, die jetzt arbeiten, dann die heute noch drankommen, dann fertig/frei.
test('Schedule-Widget: the cap never cuts a person who works now; order now, next today, done or free, household order within a group', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const users = ['Anna', 'Ben', 'Cara', 'Dax', 'Emi', 'Finn'].map((name, i) => ({ id: i + 1, display_name: name }));
  const at = (/** @type {any} */ id, /** @type {any} */ start_time, /** @type {any} */ end_time) => ({ id, name: `T${id}`, short_code: 'T', color: '#6C3AED', start_time, end_time, fields: [] });
  const entry = (/** @type {any} */ user_id, /** @type {any} */ type) => ({ user_id, source: 'pattern', shift_type: type, field_values: {} });
  const entries = [
    entry(1, null), entry(2, null), entry(3, at(1, '06:00', '08:00')), // Cara ist fertig
    entry(4, at(2, '18:00', '20:00')), // Dax kommt noch
    entry(5, at(3, '14:00', '22:00')), // Emi kommt noch (frueher id-geordnet nach Dax)
    entry(6, at(4, '06:00', '14:00')), // Finn arbeitet JETZT, hoechste id
  ];
  const html = markupOf(__test.renderScheduleWidget({ entries, previous: [], hasTypes: true }, users, '1x1', { hour: 12, minute: 0 })); // Deckel 3
  // Zusatzzeilen (data-fill-row) zeigt erst applyRowFill: gezaehlt wird, was ohne Streckung steht.
  const shown = html.split('<div class="list-row schedule-widget-row"').slice(1).filter((chunk) => !/^[^>]*data-fill-row/.test(chunk));
  const names = shown.map((chunk) => /** @type {any} */ (/schedule-widget-row__name">([^<]+)</.exec(chunk))[1]);
  nodeAssert.deepEqual(names, ['Finn', 'Dax', 'Emi'], 'now first, then the next-today people in household order; done and free are cut');
  nodeAssert.match(html, /widget__badge">4</, 'the header still counts everyone with a shift');
});

test('loadScheduleSlice() fetches yesterday too and splits it from today', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const /** @type {any[]} */ calls = [];
  const before = /** @type {any} */ (globalThis).__apiStub;
  /** @type {any} */ (globalThis).__apiStub = {
    get: /** @type {any} */ (async (/** @type {any} */ path) => {
      calls.push(path);
      if (path.startsWith('/schedule/entries')) return { data: { entries: [{ user_id: 1, date_key: '2030-05-01', shift_type: null }, { user_id: 1, date_key: '2030-04-30', shift_type: null }] } };
      return { data: [] };
    }),
  };
  // The three requests go out in the call itself, so the global stub is put back before the
  // first await: the cases of this file overlap (Node 26), and another one would get this stub.
  let loading;
  try {
    loading = __test.loadScheduleSlice('2030-05-01');
  } finally { /** @type {any} */ (globalThis).__apiStub = before; }
  const slice = await loading;
  nodeAssert.ok(calls.some((c) => c.includes('from=2030-04-30&to=2030-05-01')), 'yesterday is part of the request');
  nodeAssert.deepEqual(slice.entries.map((e) => e.date_key), ['2030-05-01']);
  nodeAssert.deepEqual(slice.previous.map((e) => e.date_key), ['2030-04-30']);
});

test('Kennzahlreihe fuehrt mit den Modulen, die sonst kein Widget zeigen', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  // Die drei Opt-in-Module sind im Werks-Layout unsichtbar (DEFAULT_HIDDEN_WIDGETS)
  // - genau deshalb sind sie die eigentlichen Kandidaten der Reihe.
  for (const id of ['rewards', 'health', 'housekeeping']) {
    assert(__test.METRIC_TILE_ORDER.includes(id),
      `„${id}" zeigt im Standard-Layout kein Widget und gehoert damit in die Kandidaten`);
  }
  // Und ohne Daten gibt es keine Kachel - eine leere Zahl ist keine Kennzahl.
  const leer = __test.selectMetricTiles(
    { ...METRIC_DATA, health: { hasMeds: false }, housekeeping: { configured: false }, rewards: { standings: [] } },
    'EUR', new Set(['budget', 'birthdays', 'notes']),
  );
  assert(leer.length === 0, 'ohne Daten und ohne Kandidaten bleibt die Reihe weg, statt leer dazustehen');
});

test('Kennzahlreihe ist eine Zeile, kein Block', async () => {
  const widgets = await import('../public/utils/dashboard-widgets.ts');
  // 671px hoch fuer vier Zahlen war der Anlass; die Mitteilung zum Bau sagte
  // „in der Hoehe, die ein Widget-Kopf kostet".
  assert(widgets.defaultWidgetSize('metrics') === '2x1',
    'die Reihe startet als Zeile - 2x2 war der Block, der 671px fuer 80px Inhalt nahm');
});

test('Kennzahlreihe bezieht ihre Hoehe aus ihrem Inhalt, nicht von aussen', async () => {
  // ZWEITER ANLAUF (Critique 2026-08-13). Nach dem ersten Fix stand die Reihe
  // mobil bei 105px - und auf dem Desktop weiter bei 361px je Kachel, fuer 71px
  // Inhalt. Die Zahl `2x1` oben war dabei die ganze Zeit gruen: sie prueft das
  // Raster-Kaestchen, nicht die gerenderte Hoehe. Ein Zielwert, der an dem
  // Viewport gruen ist, an dem der Defekt nicht lebt, ist keine Zusicherung.
  //
  // Ohne Browser pruefbar ist die URSACHE, und die sind genau zwei Werte, mit
  // denen die Reihe Hoehe von aussen bezieht: `flex: 1` laesst sie die Hoehe ihres
  // Wrappers erben (und der ist so hoch wie die hoechste Karte SEINER
  // Rasterzeile), `align-content: stretch` verteilt den Ueberschuss auf die
  // einzige Rasterzeile. Beides zusammen war der Faktor 4,5.
  // Gefragt wird der Wert, den die gezeichnete Reihe und ihre Zelle bekommen,
  // auf dem Telefon wie auf dem Desktop. `:has()` rechnet die Kaskade nicht:
  // dass die Zelle die Reihe enthaelt, steht im Markup und wird ihr als Zustand gesagt.
  const { __test } = await import('../public/pages/dashboard/index.ts');
  global.window ??= { yuvomi: null };
  const metricsHtml = __test.renderMetricTiles({ birthdays: [{ days_until: 3, name: 'Anna', kind: 'birthday' }], pinnedNotes: [{ id: 1, pinned: 1 }], pinnedNotesCount: 1 }, 'EUR', new Set(), new Set(), '2x1');
  const tree = overviewMarkup(markupOf(__test.renderWidgetWrapper(/** @type {WidgetConfig} */ ({ id: 'metrics', visible: true, order: 0, size: '2x1' }), metricsHtml, {})));
  const row = elementOf(tree, '.widget-wrapper > .metric-tiles');
  const cell = /** @type {import('./css-cascade.js').CssNode} */ (row.parentElement);
  const holdsRow = new Map([[cell, new Set(['has'])]]);
  for (const width of [390, 1440]) {
    const flex = DASH.value(row, 'flex', { env: { viewport: width } });
    assert(flex !== null && Number(flex.split(' ')[0]) === 0,
      `${width}px: die Kennzahlreihe darf ihre Hoehe nicht vom Wrapper erben (flex-grow ${flex}) - gemessen wurden daraus 361px je Kachel fuer 71px Inhalt`);
    const alignContent = DASH.value(row, 'align-content', { env: { viewport: width } }) ?? 'normal';
    assert(!['stretch', 'normal'].includes(alignContent),
      `${width}px: align-content ${alignContent} gibt der einzigen Rasterzeile allen Ueberschuss - die Reihe waechst auf ihren Inhalt, nicht auf ihren Platz`);

    // UND DIE ZELLE, NICHT NUR DIE REIHE (Critique 2026-08-13, zweite Runde).
    //
    // Die zwei Zusicherungen darueber haben die Reihe repariert und die Zelle
    // stehen lassen: `.widget-wrapper { align-self: stretch }` liess sie weiter
    // die Hoehe der hoechsten Karte ihrer Rasterzeile beanspruchen, gemessen
    // 753x360,5px fuer eine 105px hohe Reihe. Die Leere war nicht verschwunden,
    // sie war aus der getoenten Kachel auf den Grund gewandert - und dieser
    // Guard hat es nicht gesehen, weil er dieselbe Ebene prueft wie der Fix,
    // den er begleitet. Das ist das Muster, das diese Runde dreimal gefunden
    // hat: die Sonde steht dort, wo repariert wurde, nicht dort, wo es weh tat.
    const alignSelf = DASH.value(cell, 'align-self', { env: { viewport: width }, state: holdsRow });
    assert(['start', 'self-start', 'flex-start'].includes(String(alignSelf)),
      `${width}px: die ZELLE der Kennzahlreihe muss auf ihren Inhalt schrumpfen (align-self ${alignSelf}) - sonst steht die Reihe richtig und die Buehne darunter ist leer`);
  }
});

/* DW-P2-7 (Polish der Dashboard-Widgets, 2026-10-26; G1-Uebersicht-P2-2,
 * P3-2, P3-3): die Kennzahlreihe stand als zweites Kartensystem im Raster -
 * Radius 16, shadow-sm, Polster 12, Label 12/500 sekundaer, Wert 28/700,
 * 10px Luecke. Mobil lief "10 im Monat" 6px ueber die Kachel, weil die Reihe
 * kein `metric-grid`-Container war und die Wertstufen nie griffen; ab 1024px
 * lagen 41 statt 20px bis zur naechsten Kachel (111px Reihe in einer
 * 132px-Zeile). Gegen den Stand davor rot gelaufen (Dateikopie). */
const beforeMetricMaterial = pendingTests.slice();
test('DW-P2-7: die Kennzahlreihe ist aus dem Material der Widgets und ein metric-grid', async () => {
  await Promise.allSettled(beforeMetricMaterial);
  const { __test } = await import('../public/pages/dashboard/index.ts');
  global.window ??= { yuvomi: null };
  // Die Kennzahlreihe und eine Listenkachel nebeneinander im Raster, wie gezeichnet.
  const metricsHtml = __test.renderMetricTiles({ birthdays: [{ days_until: 3, name: 'Anna', kind: 'birthday' }], pinnedNotes: [{ id: 1, pinned: 1 }], pinnedNotesCount: 1 }, 'EUR', new Set(), new Set(), '2x1');
  const tasksHtml = __test.renderUrgentTasks(/** @type {Task[]} */ ([{ id: 1, title: 'T', priority: 'none', status: 'open', assigned_users: [] }]), 1, '1x1');
  const tree = overviewMarkup([
    markupOf(__test.renderWidgetWrapper(/** @type {WidgetConfig} */ ({ id: 'metrics', visible: true, order: 0, size: '2x1' }), metricsHtml, {})),
    markupOf(__test.renderWidgetWrapper(/** @type {WidgetConfig} */ ({ id: 'tasks', visible: true, order: 1, size: '1x1' }), tasksHtml, {})),
  ].join(''));
  const grid = elementOf(tree, '.dashboard__grid');
  const row = elementOf(tree, '.metric-tiles');
  const card = elementOf(tree, '.metric-tiles > .metric-card');
  const label = elementOf(tree, '.metric-tiles .metric-card__label');
  const widget = elementOf(tree, '[data-widget-id="tasks"] .widget');
  for (const width of [390, 1440]) {
    const at = { env: { viewport: width } };
    // Die Reihe ist der Container, den die Wertstufen von panel.css fragen.
    assert(DASH.value(row, 'container', at) === 'metric-grid / inline-size',
      `${width}px: .metric-tiles ist der Container metric-grid - sonst greifen die Wertstufen nie (mobil 6px Ueberlauf)`);
    // EIN Material fuer Widgets und Kacheln - Flaeche, Radius, Schatten.
    for (const prop of ['background', 'border-radius', 'box-shadow']) {
      const own = DASH.value(widget, prop, at);
      assert(own !== null && DASH.value(card, prop, at) === own, `${width}px: die Kennzahlkachel hat ${prop} der Widgets (${own})`);
    }
    assert(px(DASH.value(card, 'padding-block-start', at)) === px(token('--space-4')) && px(DASH.value(card, 'padding-inline-start', at)) === px(token('--space-4')),
      `${width}px: Polster der Kachel = Polster des Widget-Koerpers (16px), nicht die 12px der Budget-Karte`);
    // Kopf im Widget-Dialekt.
    assert(DASH.value(label, 'font-weight', at) === token('--font-weight-semibold')
      && DASH.value(label, 'color', at) === token('--color-text-primary')
      && DASH.value(label, 'font-size', at) === token('--type-secondary'),
    `${width}px: der Kachelkopf nennt den Absender wie ein Widget-Kopf: Label-Farbe, semibold, Headline-Dichtestufe`);
    // Das Gewicht des Werts (semibold) haelt seit p6b die Rolle selbst:
    // test:typography "Title 1 traegt semibold" - keine eigene Regel hier.
    // Gleicher Rhythmus: die Kacheln stehen mit der Luecke des Rasters nebeneinander.
    const gap = DASH.value(grid, 'gap', at);
    assert(gap !== null && DASH.value(row, 'gap', at) === gap, `${width}px: die Kacheln stehen mit der Rasterluecke (${gap}) nebeneinander, nicht mit eigenen 10px`);
  }
  // Seit U1 b gibt es kein Zeilenminimum mehr, an dem sich die Reihe messen
  // muesste: sie meldet ihre Kachelzeilen wie jede Liste ihre Zeilen
  // (`contentSpanRows`, bare) - vier je Reihe breit, zwei schmal.
  const reihe = (size) => Number(/class="metric-tiles"[^>]*data-span-rows="(\d+)"/.exec(markupOf(__test.renderMetricTiles({
    budget: { entryCount: 3, balance: 120, income: 200 },
    birthdays: [{ days_until: 3, name: 'Anna', kind: 'birthday' }],
    pinnedNotes: [{ id: 1, pinned: 1 }], pinnedNotesCount: 1,
  }, 'EUR', new Set(), new Set(), size)))?.[1]);
  // Zwei Kacheln: eine Reihe, schmal wie breit - genau eine Kachelhoehe (119px).
  assert(reihe('2x1') === Math.ceil(119 / widgets.TILE_GEOMETRY.unit) && reihe('1x1') === reihe('2x1'),
    `die Kennzahlreihe meldet die Hoehe einer Kachelreihe (${reihe('2x1')} / ${reihe('1x1')})`);

  // Was auch auf der Stufe nicht passt, verkleinert fitMetricLeads - auch die Kachel.
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  globalThis.ResizeObserver = class { observe() {} unobserve() {} };
  try {
    const { fitMetricLeads } = await import('../public/utils/metric-card.ts');
    const asked = [];
    fitMetricLeads({ querySelectorAll: (selector) => { asked.push(selector); return []; } });
    assert(asked.length === 1 && asked[0].split(',').map((x) => x.trim()).includes('.metric-card--tile > .metric-card__value'),
      `fitMetricLeads misst die Werte der Kennzahlkachel (gefragt: ${asked.join(' | ') || 'nichts'})`);
  } finally {
    if (saved) Object.defineProperty(globalThis, 'ResizeObserver', saved);
    else delete globalThis.ResizeObserver;
  }
  // Die Uebersicht passt die Werte an, nachdem ihr Raster gepackt ist: erst
  // dann stehen die Breiten fest (wireRowFill, nach jedem Aufbau).
  /** @type {string[]} */
  const log = [];
  const stub = stubGrid(GRID_SEED, { log: /** @type {any} */ (log) });
  Object.assign(stub.grid, {
    childElementCount: stub.tiles.length,
    /** @param {string} selector */ querySelectorAll: (selector) => { log.push(`fit ${selector}`); return []; },
  });
  await withStage({ ...OVERVIEW_STAGE, globals: { getComputedStyle: stub.style } }, async () => {
    const { ses } = await overviewSession({ grid: stub.grid, steps: ['grid'] });
    log.length = 0;
    ses.wireRowFill();
    const fit = log.findIndex((e) => e.startsWith('fit ') && e.split(',').map((x) => x.replace(/^fit /, '').trim()).includes('.metric-card--tile > .metric-card__value'));
    assert(fit > -1, `die Uebersicht passt die Werte der Kennzahlkachel an (gefragt: ${log.filter((e) => e.startsWith('fit ')).join(' | ') || 'nichts'})`);
    assert(log.lastIndexOf('write') > -1 && log.lastIndexOf('write') < fit, 'erst nach der Packung des Rasters');
  });
});

// --------------------------------------------------------
// Wetterlage, Gangart und Temperaturband (#Wetter-Kur 2026-08-17)
// --------------------------------------------------------

/**
 * DIE ICON-LISTE KOMMT VOM SERVER, NICHT AUS DIESER DATEI. `wmoIcon()` in
 * server/routes/weather.js ist die einzige Stelle, die entscheidet, welche
 * Lucide-Namen je aus Open-Meteo herausfallen koennen - eine Liste hier waere
 * die zweite Wahrheit und liefe beim naechsten WMO-Code auseinander, ohne rot
 * zu werden. Der Guard fragt deshalb die Route nach allen Codes und nimmt,
 * was sie ausliefert.
 *
 * DIESER GUARD KOMMT AUS EINEM GEMESSENEN FEHLER, nicht aus Vorsicht: die
 * Sonne bekam ihre Rotation nie, weil `'sun'.endsWith('n')` wahr ist und die
 * Tag/Nacht-Pruefung der OWM-Codes auf den Lucide-Zweig durchschlug. Ein
 * Struktur-Guard ueber die CSS-Regeln sah das nicht - die Regel existierte,
 * das Attribut kam nur nie an. Die Ebene muss die AUSGABE sein.
 */
test('jedes Wetter-Icon des Servers findet eine Lage, und die Sonne dreht sich', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  // Die Wetterroute selbst antwortet, je WMO-Code (0-99) einmal bei Tag und
  // einmal bei Nacht - der Anbieter ist eine Attrappe, die Antwort die echte.
  const { buildRouter } = await import('../server/routes/weather.js');
  const { createErrorHandler } = await import('../server/middleware/error-handler.js');
  // @ts-expect-error express 5 ships no type declarations (TS7016)
  const { default: express } = await import('express');
  const app = express();
  /** @type {{ code: number, isDay: number }} */
  let upstream = { code: 0, isDay: 1 };
  app.use('/api/v1/weather', buildRouter({
    cfgGet: (/** @type {string} */ key) => ({ weather_provider: 'open-meteo', weather_lat: String(10 + upstream.code / 100 + upstream.isDay / 1000), weather_lon: '10' })[key] ?? null,
    fetchFn: /** @type {any} */ (async () => ({
      ok: true,
      json: async () => ({
        current: { temperature_2m: 20, apparent_temperature: 20, relative_humidity_2m: 50, is_day: upstream.isDay, weather_code: upstream.code, wind_speed_10m: 5 },
        daily: { time: ['2026-06-05', '2026-06-06'], weather_code: [upstream.code, upstream.code], temperature_2m_max: [22, 22], temperature_2m_min: [14, 14] },
      }),
    })),
  }));
  app.use(createErrorHandler({ warn: () => {}, error: () => {} }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  /** @type {Set<string>} */
  const iconSet = new Set();
  try {
    const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
    for (let code = 0; code <= 99; code += 1) {
      for (const isDay of [1, 0]) {
        upstream = { code, isDay };
        const body = await (await fetch(`http://127.0.0.1:${port}/api/v1/weather/`)).json();
        for (const icon of [body.data?.current?.icon, body.data?.today?.icon, ...(body.data?.forecast ?? []).map((/** @type {{ icon: string }} */ d) => d.icon)]) {
          if (icon) iconSet.add(icon);
        }
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  const icons = [...iconSet];
  assert(icons.includes('sun') && icons.includes('moon'), `Reichweite: die Route liefert Tag und Nacht (${icons.join(', ')})`);

  const untoned = icons.filter((icon) => !__test.weatherToneKey(icon));
  assert(untoned.length === 0, `Ohne Wetterton: ${untoned.join(', ')}`);

  // Und der OWM-Legacy-Zweig, der dieselbe Funktion benutzt.
  const owm = ['01d', '01n', '02d', '02n', '03d', '04d', '09d', '10d', '11d', '13d', '50d'];
  const untonedOwm = owm.filter((code) => !__test.weatherToneKey(code));
  assert(untonedOwm.length === 0, `OWM-Code ohne Wetterton: ${untonedOwm.join(', ')}`);

  assert(__test.weatherMotionKey('sun') === 'rays', 'die Sonne muss ihre Strahlen drehen');
  assert(__test.weatherMotionKey('01d') === 'rays', 'OWM-Tagsonne muss ihre Strahlen drehen');
  assert(__test.weatherMotionKey('01n') === '', 'die klare Nacht bewegt sich nicht');
  assert(__test.weatherMotionKey('moon') === '', 'der Mond zieht nicht');
  assert(__test.weatherMotionKey('cloud-rain') === 'fall', 'Regen faellt');
  assert(__test.weatherMotionKey('cloud-lightning') === 'flash', 'das Gewitter leuchtet');
  assert(__test.weatherMotionKey('cloud') === 'drift', 'die Wolke zieht');
});

/**
 * Der Wand-Modus rendert das Wetter aus denselben Bausteinen, aber in einer
 * eigenen Komposition - und genau dort geht so etwas verloren. Aus zwei Metern
 * ist der Ton die schnellere Auskunft als die Form, deshalb traegt hier JEDER
 * Vorhersagetag seinen eigenen (anders als auf der Karte, wo der Balken das
 * uebernimmt).
 */
test('der Wand-Modus faerbt jeden Wettertag, nicht nur den aktuellen', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    const weather = {
      provider: 'open-meteo', city: 'Dortmund', units: 'metric',
      current: { temp: 21, icon: 'cloud-lightning', desc: 'wmo.95', feels_like: 20, humidity: 70, wind_speed: 9 },
      forecast: [
        { date: '2026-08-17', icon: 'cloud-lightning', desc: 'wmo.95', temp_min: 16, temp_max: 21 },
        { date: '2026-08-18', icon: 'sun', desc: 'wmo.0', temp_min: 14, temp_max: 26 },
        { date: '2026-08-19', icon: 'cloud-snow', desc: 'wmo.71', temp_min: -2, temp_max: 1 },
      ],
    };
    const html = markupOf(__test.renderWallSurface({ urgentTasks: [], upcomingEvents: [], users: [] }, weather, {}));
    const section = html.slice(html.indexOf('wall__weather'));
    const tones = [...section.matchAll(/data-weather-tone="([a-z]+)"/g)].map((m) => m[1]);
    // Die Sektion selbst + drei Tage. Ohne die Reichweitenpruefung meldete ein
    // leerer Treffer fehlerfrei „alles gut".
    nodeAssert.equal(tones.length, 4, `vier Toene erwartet, gelesen: ${tones.join(', ')}`);
    nodeAssert.deepEqual(tones, ['storm', 'storm', 'clear', 'snow'],
      'die Sektion traegt die aktuelle Lage, jeder Tag seine eigene');
    nodeAssert.match(section, /data-weather-motion="flash"/, 'die Wand kennt die Gangart der aktuellen Lage');
  });
});

test('die Temperaturbaender liegen in jeder Einheit auf denselben Grenzen', async () => {
  const { __test: { weatherTempBand } } = await import('../public/pages/dashboard/index.ts');
  // Dieselbe Wetterlage, drei Einheiten: -1 °C ist 30,2 °F ist 272,15 K, und
  // alle drei muessen „eisig" heissen. Genau diese Kette bricht, wenn jemand
  // eine Celsius-Schwelle im Code umrechnet statt sie auszuschreiben.
  for (const [units, freezing, mild, hot] of [
    ['metric', -1, 15, 30],
    ['imperial', 30, 59, 86],
    ['standard', 272, 288, 303],
  ]) {
    assert(weatherTempBand(freezing, units) === 'icy', `${units}: ${freezing} muss eisig sein`);
    assert(weatherTempBand(mild, units) === 'mild', `${units}: ${mild} muss mild sein`);
    assert(weatherTempBand(hot, units) === 'hot', `${units}: ${hot} muss heiss sein`);
  }
  assert(weatherTempBand(null, 'metric') === null, 'ohne Zahl kein Band');
  assert(weatherTempBand('x', 'metric') === null, 'ohne Zahl kein Band');
  // Eine unbekannte Einheit faellt auf metrisch zurueck statt auf undefined.
  assert(weatherTempBand(25, 'kelvinish') === 'warm', 'unbekannte Einheit faellt auf metrisch');
});

test('die Spanne der Vorhersage bleibt ein Balken, auch wenn die Woche flach ist', async () => {
  const { __test: { weatherSpanModel } } = await import('../public/pages/dashboard/index.ts');
  const flat = weatherSpanModel(/** @type {WeatherDay[]} */ ([
    { temp_min: 10, temp_max: 10 }, { temp_min: 10, temp_max: 10 },
  ]));
  const one = flat(/** @type {WeatherDay} */ ({ temp_min: 10, temp_max: 10 }));
  assert(one.to - one.from >= 0.13, 'eine flache Woche darf keinen unsichtbaren Balken ergeben');
  assert(one.from >= 0 && one.to <= 1, 'der Balken bleibt in seiner Spur');

  const week = weatherSpanModel(/** @type {WeatherDay[]} */ ([
    { temp_min: 0, temp_max: 10 }, { temp_min: 10, temp_max: 20 }, { temp_min: 5, temp_max: 15 },
  ]));
  const cold = week(/** @type {WeatherDay} */ ({ temp_min: 0, temp_max: 10 }));
  const warm = week(/** @type {WeatherDay} */ ({ temp_min: 10, temp_max: 20 }));
  assert(cold.from === 0 && warm.to === 1, 'die Woche spannt von ihrem Minimum bis zu ihrem Maximum');
  assert(warm.from > cold.from, 'der waermere Tag liegt weiter rechts');

  assert(weatherSpanModel([]) === null, 'ohne Vorhersage kein Modell');
  assert(weatherSpanModel(/** @type {WeatherDay[]} */ (/** @type {unknown} */ ([{ temp_min: 'x', temp_max: 'y' }]))) === null, 'ohne Zahlen kein Modell');
});

// Kalendertag der Route: der Fall steht am Ende der Datei - er stellt Uhr und
// Haushaltszone fest und laeuft deshalb nach allen anderen.

// --------------------------------------------------------
// Wetter: welcher Tag heisst "Heute" (#851)
// --------------------------------------------------------
/* Ein Vorhersagetag wird an seinem DATUM benannt, nie an seiner Position.
 *
 * Die Position war die Falle: der Server trennt den laufenden Tag aus
 * `forecast` heraus, `forecast[0]` ist also morgen - hart als „Heute"
 * beschriftet las sich die Reihe, als fehle ein Tag. Auf einem Wandtablet und
 * auf dem Handy stand derselbe Fehler zweimal, weil beide Fassungen dieselbe
 * Zeile kopiert hatten.
 *
 * Bezugsgroesse ist `weather.today.date`, der Kalendertag AM WETTERORT. Fehlt
 * er, gibt es kein „Heute" - lieber kein Label als ein falsches. */

/** @typedef {WeatherData & { today: { date: string, temp_min: number, temp_max: number, icon: string, desc: string } }} WeatherFixture */

const WEATHER_FIXTURE = /** @type {WeatherFixture} */ ({
  units: 'metric',
  city: 'Honolulu',
  current: { temp: 26, feels_like: 27, humidity: 70, icon: 'sun', desc: 'wmo.0', wind_speed: 8 },
  today: { date: '2026-08-24', temp_min: 22, temp_max: 29, icon: 'sun', desc: 'wmo.0' },
  forecast: [
    { date: '2026-08-25', temp_min: 21, temp_max: 28, icon: 'cloud', desc: 'wmo.3' },
    { date: '2026-08-26', temp_min: 20, temp_max: 27, icon: 'cloud-rain', desc: 'wmo.61' },
    { date: '2026-08-27', temp_min: 22, temp_max: 30, icon: 'sun', desc: 'wmo.0' },
  ],
});

test('Wetter: der erste Vorhersagetag heisst nicht "Heute"', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const label = __test.weatherDayLabel(WEATHER_FIXTURE, WEATHER_FIXTURE.forecast[0].date);
  assert(label !== 'common.today', 'forecast[0] ist morgen und darf nicht "Heute" heissen');
  assert(label === 'Di', `Wochentag erwartet, bekam: ${label}`);
});

test('Wetter: ein Tag, der wirklich heute ist, heisst "Heute"', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  assert(
    __test.weatherDayLabel(WEATHER_FIXTURE, WEATHER_FIXTURE.today.date) === 'common.today',
    'der laufende Tag traegt das Heute-Label',
  );
});

test('Wetter: ohne Bezugstag gibt es kein "Heute"', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const blind = /** @type {WeatherData} */ (/** @type {unknown} */ ({ ...WEATHER_FIXTURE, today: null }));
  for (const d of WEATHER_FIXTURE.forecast) {
    assert(
      __test.weatherDayLabel(blind, d.date) !== 'common.today',
      'ohne today.date darf kein Tag geraten werden',
    );
  }
});

test('Wetter-Verfuegbarkeit: der Grund des Proxys entscheidet, die Praeferenzen nur ohne Antwort', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const avail = __test.weatherAvailableFrom;
  const HH = { weather_source: { source: 'db' }, weather_user: {} };
  const NONE = { weather_source: { source: 'none' }, weather_user: { lat: null, lon: null } };
  const MEMBER = { weather_source: { source: 'none' }, weather_user: { lat: '51.5', lon: '7.4' } };
  assert(avail({ data: { current: {} } }, NONE) === true, 'Daten sind immer verfuegbar');
  assert(avail({ data: null, reason: 'upstream_error' }, NONE) === true, 'gescheitert heisst eingerichtet');
  assert(avail({ data: null, reason: 'not_configured' }, HH) === false,
    'der Proxy kennt die ganze Regel - sein "nicht eingerichtet" schlaegt die Haushaltsquelle');
  // Die Anfrage selbst scheiterte (`.catch` im Client): kein Grund, also die Praeferenzen.
  assert(avail({ data: null }, HH) === true, 'Haushalt eingerichtet');
  assert(avail({ data: null }, MEMBER) === true, 'Standort des Mitglieds zaehlt mit');
  assert(avail({ data: null }, NONE) === false, 'nichts eingerichtet');
  assert(avail(null, null) === false, 'vor dem Laden verspricht nichts eine Kachel');
});

test('Wetter-Karte ohne Wetter: ruhiger Zustand, kein Alarm, Aktualisieren bleibt', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const html = markupOf(__test.renderWeatherUnavailable());
  assert(html.includes('dashboard.weatherUnavailable'), 'der Zustand sagt, was los ist');
  assert(html.includes('id="weather-refresh-btn"'), 'der Weg zurueck bleibt');
  assert(!/role="alert"/.test(html), 'kein Alarm bei jedem Aufbau');
});

test('Wetter-Karte: die Reihe beginnt beschriftet mit morgen, nicht mit "Heute"', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const html = markupOf(__test.renderWeatherWidget(WEATHER_FIXTURE));
  const labels = [...html.matchAll(/class="weather-forecast__label[^"]*">([^<]*)</g)].map((m) => m[1]);
  assert(labels.length === 3, `drei Vorhersagetage erwartet, bekam ${labels.length}`);
  assert(labels[0] !== 'common.today', 'die Karte beschriftet morgen als "Heute"');
  assert(!html.includes('weather-forecast__label--today'), 'kein Tag der Reihe ist heute');
});

test('Wetter-Wand: dieselbe Regel, nicht nur auf der Karte', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const html = markupOf(__test.renderWallWeather(WEATHER_FIXTURE));
  const labels = [...html.matchAll(/class="wall-weather__day-label">([^<]*)</g)].map((m) => m[1]);
  assert(labels.length === 3, `drei Vorhersagetage erwartet, bekam ${labels.length}`);
  assert(labels[0] !== 'common.today', 'die Wand beschriftet morgen als "Heute"');
});

/* Hoch und Tief des laufenden Tages: die Karte trug fuer jeden Folgetag eine
 * Spanne, fuer heute aber nur den Momentanwert - genau die Luecke aus #851. */
test('Wetter: der Hauptblock traegt Hoch und Tief des laufenden Tages', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const html = markupOf(__test.renderWeatherWidget(WEATHER_FIXTURE));
  assert(html.includes('weather-widget__range-high'), 'Hoechstwert fehlt im Hauptblock');
  assert(/weather-widget__range-high"[^>]*>29°/.test(html), 'falscher Hoechstwert');
  assert(/weather-widget__range-low"[^>]*>22°/.test(html), 'falscher Tiefstwert');
  assert(html.includes('dashboard.weatherHighLow'), 'die Zahlenpaarung braucht eine Vorlesehilfe');
  assert(/<span (?=[^>]*role="img")[^>]*class="weather-widget__range"/.test(html),
    'die Vorlesehilfe braucht eine Rolle - auf einem rollenlosen span mit aria-hidden-Kindern haengt sie an nichts');
});

test('Wetter: ohne Tageswerte bleibt die Hoch/Tief-Zeile weg statt leer zu stehen', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const ohne = { ...WEATHER_FIXTURE, today: { date: '2026-08-24', temp_min: null, temp_max: null } };
  assert(
    !markupOf(__test.renderWeatherWidget(ohne)).includes('weather-widget__range'),
    'ohne Zahlen darf die Zeile nicht erscheinen',
  );
  assert(
    !markupOf(__test.renderWeatherWidget(/** @type {WeatherData} */ (/** @type {unknown} */ ({ ...WEATHER_FIXTURE, today: null })))).includes('weather-widget__range'),
    'ohne today darf die Zeile nicht erscheinen',
  );
});

test('Dashboard serialisiert linked occurrences ohne rohe Persistenzfelder', async () => {
  const { get } = await import('../server/db.js');
  const { createCalendarApp } = await import('./calendar-app.js');
  const routeDb = get();
  const owner = routeDb.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-occurrence-review', 'Occurrence Reviewer', 'x', '#007AFF', 'member')
  `).run().lastInsertRowid;
  const slot = addLocalDays(today, 1);
  const moved = addLocalDays(today, 2);
  const masterId = routeDb.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, recurrence_rule, created_by, visibility)
    VALUES ('Dashboard review master', ?, ?, 'FREQ=DAILY;COUNT=3', ?, 'all')
  `).run(`${slot}T09:00:00`, `${slot}T10:00:00`, owner).lastInsertRowid;
  const childId = routeDb.prepare(`
    INSERT INTO calendar_events
      (title, start_datetime, end_datetime, created_by, visibility,
       recurrence_parent_id, recurrence_id, overridden_fields)
    VALUES ('Dashboard review child', ?, ?, ?, 'all', ?, ?,
            '["title","start_datetime","end_datetime","assignments"]')
  `).run(`${moved}T11:00:00`, `${moved}T12:00:00`, owner, masterId, slot).lastInsertRowid;
  routeDb.prepare('INSERT INTO event_assignments (event_id, user_id) VALUES (?, ?)')
    .run(childId, owner);
  routeDb.prepare('INSERT INTO calendar_event_exceptions (event_id, exception_date) VALUES (?, ?)')
    .run(masterId, slot);

  const app = await createCalendarApp({
    mount: ['dashboard'],
    auth: (req, _res, next) => {
      req.authUserId = owner;
      req.session = { userId: owner, role: 'member' };
      next();
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const body = await (await fetch(`http://127.0.0.1:${server.address().port}/api/v1/dashboard/?events_scope=mine`)).json();
    const child = body.upcomingEvents.find((event) => Number(event.id) === Number(childId));
    nodeAssert.ok(child, 'linked occurrence musí být v dashboard odpovědi');
    nodeAssert.equal(child.series_id, Number(masterId));
    nodeAssert.equal(child.recurrence_id, slot);
    nodeAssert.equal(child.is_occurrence_override, true);
    nodeAssert.equal(child.can_override_occurrence, true);
    for (const key of ['recurrence_parent_id', 'recurrence_identity', 'overridden_fields']) {
      nodeAssert.equal(Object.hasOwn(child, key), false, `${key} nesmí uniknout z API`);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    routeDb.prepare('DELETE FROM users WHERE id = ?').run(owner);
  }
});

// --------------------------------------------------------
// Ergebnis
// --------------------------------------------------------
test('das Familienmitglieder-Widget kennt die eigene Schicht statt "Heute frei" zu behaupten (S-18)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const users = [{ id: 1, display_name: 'Anna', avatar_color: '#6C3AED' }];
  // Ohne data.schedule (Schedule-Kachel nicht sichtbar): unveraendertes Verhalten.
  const withoutSchedule = markupOf(__test.renderFamilyWidget(users, {}));
  nodeAssert.match(withoutSchedule, /todayFree/, 'ohne geladene Schichtplan-Daten bleibt die alte "Heute frei"-Zeile');
  // Mit einer echten Schicht heute: die Zeile nennt die Schicht, nicht "frei".
  const withShift = markupOf(__test.renderFamilyWidget(users, {
    schedule: { entries: [{ user_id: 1, shift_type: { short_code: 'E', name: 'Early shift' } }] },
  }));
  nodeAssert.match(withShift, /E · Early shift/, 'die eigene Schicht ersetzt die "frei"-Behauptung');
  nodeAssert.ok(!/todayFree/.test(withShift), 'kein Widerspruch zur Schedule-Kachel mehr');
  // Ein freier Tag (Schedule geladen, aber kein Eintrag fuer diese Person) sagt weiterhin "frei".
  const stillFree = markupOf(__test.renderFamilyWidget(users, { schedule: { entries: [] } }));
  nodeAssert.match(stillFree, /todayFree/, 'ein wirklich freier Tag darf weiterhin "Heute frei" sagen');
});

test('Wand-Modus: Screensaver-Knopf erscheint mit screensaverEnabled, nicht ohne (#1766)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    const data = /** @type {WallData} */ ({ urgentTasks: /** @type {OverviewTask[]} */ (wallTasks(1)), users: [] });
    const on  = markupOf(__test.renderWallSurface(data, null, { screensaverEnabled: true }));
    const off = markupOf(__test.renderWallSurface(data, null, { screensaverEnabled: false }));
    nodeAssert.match(on,  /id="wall-screensaver-start"/, 'mit Flag: Knopf da');
    nodeAssert.ok(!/id="wall-screensaver-start"/.test(off), 'ohne Flag: kein Knopf');
    // Der Ausstieg muss in beiden Faellen vorhanden sein.
    nodeAssert.match(on,  /id="wall-exit"/, 'Ausstieg bleibt mit Flag');
    nodeAssert.match(off, /id="wall-exit"/, 'Ausstieg bleibt ohne Flag');
  });
});

// `localStorage` fuer GENAU EINEN synchronen Aufruf ersetzen. Die Faelle dieser
// Datei laufen nebenlaeufig an (`test()` reiht sie nur ein): wer einen Stub ueber
// ein `await` hinweg stehen laesst, gibt ihn dem naechsten Fall als „vorher"
// mit, und der stellt ihn am Ende wieder her - nach der Suite meldete
// `localStorage` dann fuer jeden Schluessel einen laufenden Timer. Deshalb der
// Deskriptor statt des Werts (Node fuehrt `localStorage` als Accessor) und kein
// `await` zwischen Setzen und Zuruecksetzen.
function withLocalStorageSync(stub, fn) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { value: stub, configurable: true, writable: true });
  try {
    return fn();
  } finally {
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
    else delete globalThis.localStorage;
  }
}

test('Wand-Modus: Screensaver-Knopf faellt weg, solange ein Timer laeuft (#1766)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    const data = /** @type {WallData} */ ({ urgentTasks: /** @type {OverviewTask[]} */ (wallTasks(1)), users: [] });
    // Einen laufenden Timer eintragen: der Schluesseleintrag ist ein zukuenftiger Zeitstempel.
    const running = { getItem: () => String(Date.now() + 120_000), setItem() {}, removeItem() {} };
    const html = withLocalStorageSync(running, () => markupOf(__test.renderWallSurface(data, null, { screensaverEnabled: true })));
    nodeAssert.match(html, /id="wall-timer-stop"/, 'Reichweite: der Timer laeuft in diesem Aufbau');
    nodeAssert.ok(!/id="wall-screensaver-start"/.test(html),
      'laufender Timer verdraengt den Screensaver-Knopf');
  });
});

test('Wand-Modus: der Schoner-Knopf traegt nur sein Zeichen, Name und Tooltip stehen am Knopf (#1766)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    const html = markupOf(__test.renderWallSurface(/** @type {WallData} */ ({ urgentTasks: /** @type {OverviewTask[]} */ (wallTasks(1)), users: [] }), null, { screensaverEnabled: true }));
    const button = html.match(/<button[^>]*id="wall-screensaver-start"[\s\S]*?<\/button>/)?.[0] ?? '';
    nodeAssert.ok(button, 'Reichweite: der Knopf steht im Markup');
    nodeAssert.match(button, /aria-label="dashboard\.wallScreensaverStart"/, 'zugaenglicher Name');
    nodeAssert.match(button, /title="dashboard\.wallScreensaverStart"/, 'Tooltip fuer den Zeiger');
    nodeAssert.match(button, /class="wall__foot-btn wall__foot-btn--icon"/, 'die Icon-Form des Fussknopfs');
    nodeAssert.match(button, /data-lucide="image"/, 'das Zeichen');
    // Ein sichtbares Wort machte die Gruppe wieder so breit wie die Sprache
    // (gemessen: de 416px, die Startknoepfe rutschten um bis zu 100px).
    nodeAssert.ok(!/wall__foot-btn-label/.test(button), 'kein sichtbares Wort im Schoner-Knopf');
    // Der Ausstieg daneben behaelt seines (#1559).
    const exit = html.match(/<button[^>]*id="wall-exit"[\s\S]*?<\/button>/)?.[0] ?? '';
    nodeAssert.match(exit, /wall__foot-btn-label[^>]*>dashboard\.wallExit</, 'der Ausstieg bleibt beschriftet');
  });
});

test('rebuildWall gibt screensaverEnabled an renderWallSurface weiter (Verdrahtungsschutz, #1766)', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  await withWallWindow(() => {
    let captured = '';
    // Minimale Shell-Attrappe: rebuildWall zeichnet via draw(shell, template) hinein
    // (ein Fragment aus dem Dokument der Shell, gereicht an replaceChildren).
    const shell = {
      ownerDocument: litDocument,
      replaceChildren(/** @type {unknown[]} */ ...nodes) { captured = nodesMarkup(nodes); },
    };
    // wireWallSurface bricht sofort ab, wenn container.querySelector('.wall') null liefert.
    // Die Verdrahtung des Klicks misst der Fall weiter unten ueber render().
    const container = { querySelector: () => null };
    const signal = { addEventListener() {} };
    const build = (screensaverEnabled) => __test.rebuildWall(/** @type {Element} */ (/** @type {unknown} */ (container)), /** @type {HTMLElement} */ (/** @type {unknown} */ (shell)), {
      data: { urgentTasks: wallTasks(1), users: [] },
      weather: null,
      failed: false,
      updatedAt: null,
      rerender: () => {},
      signal,
      fit: { show() {} },
      screensaverEnabled,
    });
    // Kein laufender Timer: safeGet gibt null zurueck, readWallTimer liefert state:'idle'.
    const idle = { getItem: () => null, setItem() {}, removeItem() {} };
    withLocalStorageSync(idle, () => build(true));
    nodeAssert.match(captured, /id="wall-screensaver-start"/,
      'screensaverEnabled:true kommt in der Shell-HTML an');
    withLocalStorageSync(idle, () => build(false));
    nodeAssert.match(captured, /id="wall-exit"/, 'Reichweite: die Shell wurde neu gefuellt');
    nodeAssert.ok(!/id="wall-screensaver-start"/.test(captured),
      'screensaverEnabled:false erzeugt keinen Knopf in der Shell');
  });
});

// DIE DREI GELENKE DES SCHONER-KNOPFS, UEBER render() GEMESSEN (#1766).
// Die Faelle oben rufen `renderWallSurface` und `rebuildWall` direkt und reichen
// das Flag selbst hinein. Was die Seite daraus macht, sieht keiner von ihnen:
//   (a) render() reicht das Flag an rebuildWall weiter,
//   (b) es kommt aus `screensaver_enabled` der Praeferenzen,
//   (c) der Klick ruft preview() und sagt bei `false` den einen Satz.
// Jedes der drei liess sich einzeln abklemmen, ohne dass ein Fall rot wurde.
// Hier laeuft deshalb die echte Seite gegen eine Attrappe des Containers, und
// der Knopf, den `wireWallSurface` findet, ist der aus dem Markup, das die Seite
// gerade geschrieben hat: ein Handler an einer anderen ID bleibt ungebunden.
// `preview()` ist das echte aus components/photo-screensaver.ts; gesteuert wird
// nur, was die Fotoroute antwortet.
//
// Der Fall haelt seine Globals ueber mehrere `await` und wartet deshalb zuerst
// auf alle Faelle davor - sonst saehen sie seine Attrappen.
const beforeScreensaverWiring = pendingTests.slice();
test('Wand-Modus: render() reicht screensaver_enabled bis zum Knopf, der Klick ruft preview() und meldet false (#1766)', async () => {
  await Promise.allSettled(beforeScreensaverWiring);
  const names = ['window', 'document', 'localStorage', 'location', 'history', 'MutationObserver', 'setTimeout', 'setInterval', '__apiStub'];
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  const timeouts = [];
  const intervals = [];

  const makeNode = () => {
    const attrs = new Map();
    const listeners = new Map();
    return {
      dataset: {},
      style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      listeners,
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
      removeEventListener() {},
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute: (name) => attrs.get(name) ?? null,
      removeAttribute(name) { attrs.delete(name); },
      hasAttribute: (name) => attrs.has(name),
      toggleAttribute(name, force) { if (force ?? !attrs.has(name)) attrs.set(name, ''); else attrs.delete(name); },
      querySelector: () => null,
      querySelectorAll: () => [],
      append() {},
      appendChild() {},
      remove() {},
      contains: () => false,
      focus() {},
      getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    };
  };

  // Der Container kennt genau das, was die Seite hineingeschrieben hat: die
  // Shell traegt das Markup des letzten Aufbaus, `.wall` gibt es, sobald es
  // darin steht, und ein Knopf existiert nur unter der ID aus diesem Markup.
  let shellHtml = '';
  let buttons = new Map();
  const shell = Object.assign(makeNode(), {
    ownerDocument: litDocument,
    replaceChildren(/** @type {any[]} */ ...nodes) { shellHtml = nodesMarkup(nodes); buttons = new Map(); },
    insertAdjacentHTML(_position, html) { shellHtml += html; },
  });
  const wall = Object.assign(makeNode(), {
    querySelector(selector) {
      const id = /^#([\w-]+)$/.exec(selector)?.[1];
      if (!id || !shellHtml.includes(`id="${id}"`)) return null;
      if (!buttons.has(id)) buttons.set(id, makeNode());
      return buttons.get(id);
    },
  });
  const container = Object.assign(makeNode(), {
    ownerDocument: litDocument,
    replaceChildren(/** @type {any[]} */ ...nodes) { shellHtml = nodesMarkup(nodes); buttons = new Map(); },
    insertAdjacentHTML(_position, html) { shellHtml += html; },
    querySelector(selector) {
      if (selector === '#dashboard-shell') return shell;
      if (selector === '.wall') return /class="wall"/.test(shellHtml) ? wall : null;
      return null;
    },
  });

  const toasts = [];
  const asked = [];
  let prefs = {};
  let photos = { data: { enabled: true, photos: [] } };
  const root = makeNode();
  root.setAttribute('data-wall-mode', '');
  const globals = {
    window: Object.assign(makeNode(), {
      yuvomi: { showToast: (...args) => toasts.push(args), isModuleDisabled: () => false },
      requestAnimationFrame: () => 0,
      cancelAnimationFrame() {},
      innerWidth: 1280,
      innerHeight: 800,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    }),
    document: Object.assign(makeNode(), {
      documentElement: root,
      body: makeNode(),
      hidden: false,
      createElement: () => makeNode(),
      getElementById: () => null,
    }),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { pathname: '/', search: '', hash: '', href: 'http://wall.test/' },
    // Die Wand haelt einen History-Marker fuer Zurueck (#1559, overlay-history.js).
    history: { state: null, pushState(state) { this.state = state; }, replaceState(state) { this.state = state; }, back() {}, go() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    // Der Schoner bewaffnet seinen Wartetimer schon beim Laden des Moduls
    // (fuenf Minuten) - er hielte den Prozess so lange offen. Die Timer laufen
    // echt und werden am Ende geloescht.
    setTimeout: (...args) => { const handle = realSetTimeout(...args); timeouts.push(handle); return handle; },
    setInterval: (...args) => { const handle = realSetInterval(...args); intervals.push(handle); return handle; },
    __apiStub: {
      get: async (path) => {
        asked.push(path);
        if (path === '/preferences') return { data: prefs };
        if (path === '/screensaver/photos') return photos;
        if (path.startsWith('/dashboard')) return { urgentTasks: wallTasks(1), upcomingEvents: [], users: [] };
        return { data: null };
      },
    },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
  const controller = new AbortController();
  try {
    const { render } = await import('../public/pages/dashboard/index.ts');
    const user = /** @type {SessionUser} */ ({ id: 1, role: 'admin', display_name: 'Anna' });

    // (b) Ohne das Flag in den Praeferenzen: eine Wand, aber kein Knopf.
    prefs = { screensaver_enabled: false };
    await render(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)), { user, signal: controller.signal });
    await settle();
    nodeAssert.ok(asked.includes('/preferences'), 'Reichweite: render() hat die Praeferenzen geholt');
    nodeAssert.match(shellHtml, /id="wall-exit"/, 'Reichweite: die Wand ist aufgebaut');
    nodeAssert.ok(!/id="wall-screensaver-start"/.test(shellHtml), 'screensaver_enabled:false - kein Knopf');

    // (a) + (b) Mit dem Flag: der Knopf steht im Markup, das render() schreibt.
    prefs = { screensaver_enabled: true };
    await render(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)), { user, signal: controller.signal });
    await settle();
    nodeAssert.match(shellHtml, /id="wall-screensaver-start"/,
      'screensaver_enabled:true kommt ueber render() und rebuildWall am Knopf an');

    // (c) Der Handler haengt am Knopf aus diesem Markup.
    const clicks = buttons.get('wall-screensaver-start')?.listeners.get('click') ?? [];
    nodeAssert.equal(clicks.length, 1, 'genau ein Klick-Handler am Schoner-Knopf');

    // preview() meldet false (keine Fotos): die Fotoroute wurde gefragt, und
    // der eine Satz kommt als Toast.
    asked.length = 0;
    await clicks[0]({ detail: 1 });
    nodeAssert.ok(asked.includes('/screensaver/photos'), 'der Klick ruft preview() - die Fotoroute wurde gefragt');
    nodeAssert.deepEqual(toasts, [['dashboard.wallScreensaverNone', 'default']], 'false: der Toast sagt es (info ist kein Toast-Typ von utils/toast-show.ts)');

    // preview() meldet true (ein Foto): kein zweiter Toast.
    photos = { data: { enabled: true, photos: [{ id: 'p1', takenAt: null }] } };
    asked.length = 0;
    await clicks[0]({ detail: 1 });
    nodeAssert.ok(asked.includes('/screensaver/photos'), 'Reichweite: auch dieser Klick lief durch preview()');
    nodeAssert.equal(toasts.length, 1, 'true: der Schoner laeuft, kein Toast');
  } finally {
    controller.abort();
    for (const handle of timeouts) clearTimeout(handle);
    for (const handle of intervals) clearInterval(handle);
    for (const name of names) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete globalThis[name];
    }
  }
});

// --------------------------------------------------------
// DW-P1-2: Eine Aktion im Blatt laesst die Uebersicht stehen
// --------------------------------------------------------
// Erledigen, Bearbeiten, Loeschen, Fasten aus einem Blatt ueber der Uebersicht
// riefen `rerender` = das volle render(): Skelett ueber dem Inhalt, die Seite
// schrumpfte auf Bildschirmhoehe, der Scroll fiel auf 0 (gemessen 400 -> 0,
// 120-250 ms Skelett), und die erledigte Zeile war ohne Ausklappen weg.
//
// Hier laeuft die echte Seite gegen eine Attrappe des Containers. Geklickt
// wird die Aufgabenzeile aus dem Markup, das render() geschrieben hat; das
// Aufgabenmodul ist ein Stub, der das `onChanged` des Blatts in die Hand gibt.
// Gezaehlt wird, was danach passiert: kein Schreiben in den Container (das
// waere render()), kein Skelett, ein neuer Stand in der Flaeche, und die
// gehende Zeile ist vorher per collapseRow geschlossen.
register(`data:text/javascript,${encodeURIComponent(`
  export async function resolve(spec, ctx, next) {
    if (spec === '/pages/tasks/index.ts') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export const openTaskById = (id, opts) => globalThis.__openTaskById?.(id, opts); export const openNewTask = (opts) => globalThis.__openNewSheet?.("/tasks", opts);') };
    if (spec === '/pages/calendar/index.ts') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export const openNewEvent = (opts) => globalThis.__openNewSheet?.("/calendar", opts); export const openEventById = (id, opts) => globalThis.__openEventById?.(id, opts);') };
    if (spec === '/pages/notes/index.ts') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export const openNewNote = (opts) => globalThis.__openNewSheet?.("/notes", opts);') };
    return next(spec, ctx);
  }`)}`);
const beforeQuietRefresh = pendingTests.slice();
test('DW-P1-2 + DW-P3-13: onChanged eines Blatts gleicht still ab - kein render(), kein Skelett, die gehende Zeile schliesst; der Wetter-Takt baut nur bei neuer Antwort', async () => {
  await Promise.allSettled(beforeQuietRefresh);
  const names = ['window', 'document', 'localStorage', 'location', 'history', 'MutationObserver', 'setTimeout', 'setInterval', 'CSS', 'ResizeObserver', '__apiStub', '__openTaskById', '__motionStub'];
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  const timeouts = [];
  const intervals = [];
  const ticks = [];
  const log = [];

  const makeNode = (attrs = new Map()) => {
    const listeners = new Map();
    return {
      dataset: {},
      style: {},
      hidden: false,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      listeners,
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
      removeEventListener() {},
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute: (name) => attrs.get(name) ?? null,
      removeAttribute(name) { attrs.delete(name); },
      hasAttribute: (name) => attrs.has(name),
      toggleAttribute() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      closest: () => null,
      append() {},
      appendChild() {},
      prepend() {},
      before() {},
      remove() {},
      contains: () => false,
      focus() {},
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    };
  };

  // Die Flaeche kennt genau das, was die Seite hineingeschrieben hat. Eine
  // Aufgabenzeile gibt es fuer jedes `data-task-id` darin - als derselbe
  // Knoten, bis die Flaeche neu geschrieben wird.
  let shellHtml = '';
  let rows = new Map();
  const shell = makeNode();
  const taskRows = () => [...shellHtml.matchAll(/class="list-row task-item"[^>]*? data-task-id="(\d+)"/g)].map(([, id]) => {
    if (!rows.has(id)) {
      const row = makeNode(new Map([['data-task-id', id]]));
      row.dataset.taskId = id;
      row.closest = (selector) => {
        if (selector.includes('data-widget-id')) return { dataset: { widgetId: 'tasks' } };
        if (selector === '#dashboard-shell') return shell;
        return row;
      };
      rows.set(id, row);
    }
    return rows.get(id);
  });
  Object.assign(shell, {
    ownerDocument: litDocument,
    replaceChildren(/** @type {any[]} */ ...nodes) {
      shellHtml = nodesMarkup(nodes); rows = new Map();
      if (nodes.length) log.push(['shell', /widget-skeleton/.test(shellHtml) ? 'skeleton' : 'content']);
    },
    insertAdjacentHTML(_position, html) {
      shellHtml += html;
      log.push(['shell', /widget-skeleton/.test(html) ? 'skeleton' : 'content']);
    },
    querySelectorAll: (selector) => (/data-task-id/.test(selector) ? taskRows() : []),
  });
  const container = Object.assign(makeNode(), {
    ownerDocument: litDocument,
    replaceChildren(/** @type {any[]} */ ...nodes) { log.push(['container']); shellHtml = nodesMarkup(nodes); rows = new Map(); },
    insertAdjacentHTML(_position, html) { shellHtml += html; },
    querySelector: (selector) => (selector === '#dashboard-shell' ? shell : null),
    querySelectorAll: (selector) => (/task-item\[data-task-id\]/.test(selector) ? taskRows() : []),
  });
  // Ein traeges Dokument fuer den Blick voraus (rowsLeaving): es kennt eine
  // Aufgabe, wenn das Markup ihre Zeile traegt.
  const inertDoc = () => {
    let html = '';
    return {
      body: { ownerDocument: litDocument, insertAdjacentHTML(_position, markup) { html += markup; }, prepend(/** @type {any[]} */ ...nodes) { html += nodesMarkup(nodes); } },
      querySelector: (selector) => {
        const id = /\[data-task-id="(\d+)"\]/.exec(selector)?.[1];
        return id && html.includes(`data-task-id="${id}"`) ? {} : null;
      },
    };
  };

  let tasks = [5, 6];
  let countdowns = [];
  let weather = { provider: 'open-meteo', city: 'Dortmund', units: 'metric', current: { temp: 21, icon: 'sun', desc: 'wmo.0' }, forecast: [] };
  const asked = [];
  const globals = {
    window: Object.assign(makeNode(), {
      yuvomi: { showToast() {}, isModuleDisabled: () => false, replacePageFab() {} },
      requestAnimationFrame: () => 0,
      cancelAnimationFrame() {},
      innerWidth: 1440,
      innerHeight: 900,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    }),
    document: Object.assign(makeNode(), {
      documentElement: makeNode(),
      body: makeNode(),
      hidden: false,
      activeElement: null,
      createElement: () => makeNode(),
      getElementById: () => null,
      implementation: { createHTMLDocument: () => inertDoc() },
    }),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { pathname: '/', search: '', hash: '', href: 'http://overview.test/' },
    history: { state: null, pushState() {}, replaceState() {}, back() {}, go() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    setTimeout: (...args) => { const handle = realSetTimeout(...args); timeouts.push(handle); return handle; },
    setInterval: (...args) => { const handle = realSetInterval(...args); intervals.push(handle); ticks.push(args); return handle; },
    CSS: { escape: (value) => String(value), supports: () => false },
    __apiStub: {
      get: async (path) => {
        asked.push(path);
        // Nur die Aufgabenkachel: sie traegt die Zeilen, um die es geht.
        // Dazu der Countdown: seine Kachel steht nur, wenn es einen gibt
        // (setCountdownAvailability) - der Abgleich muss das neu lesen.
        if (path === '/preferences') return { data: { dashboard_widgets: [{ id: 'tasks', visible: true, order: 0, size: '1x2' }, { id: 'countdown', visible: true, order: 1, size: '1x1' }] } };
        if (path.startsWith('/dashboard')) {
          return { urgentTasks: tasks.map((id) => ({ id, title: `Aufgabe ${id}`, status: 'open', priority: 'high', due_date: null })), openTaskCount: tasks.length, upcomingEvents: [], users: [], countdowns };
        }
        if (path.startsWith('/weather')) return { data: weather };
        return { data: null };
      },
    },
    __openTaskById: async (id, opts) => { log.push(['open', String(id)]); opened = opts; },
    __motionStub: (name, host) => { if (name === 'collapseRow') log.push(['collapseRow', host?.dataset?.taskId ?? null]); },
  };
  let opened = null;
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  const settle = async () => { for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
  const controller = new AbortController();
  try {
    const { render } = await import('../public/pages/dashboard/index.ts');
    await render(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)), { user: /** @type {SessionUser} */ ({ id: 1, role: 'admin', display_name: 'Anna' }), signal: controller.signal });
    await settle();
    nodeAssert.match(shellHtml, /data-task-id="5"/, 'Reichweite: die Aufgabenkachel steht mit Aufgabe 5');
    nodeAssert.doesNotMatch(shellHtml, /data-widget-id="countdown"/, 'Reichweite: ohne Countdown keine Countdown-Kachel');

    const row = taskRows().find((el) => el.dataset.taskId === '5');
    const clicks = row?.listeners.get('click') ?? [];
    nodeAssert.equal(clicks.length, 1, 'die Zeile oeffnet ihr Blatt per Klick');
    await clicks[0]();
    await settle();
    nodeAssert.equal(typeof opened?.onChanged, 'function', 'Reichweite: das Blatt bekommt ein onChanged');
    const sheet = /** @type {any} */ (opened);
    nodeAssert.equal(sheet?.user?.id, 1, 'und den angemeldeten Menschen: an ihm haengt, wessen Kommentare es sind (#918)');
    nodeAssert.equal(sheet?.container, container);

    // Aufgabe 5 ist im Blatt erledigt: der Server nennt sie nicht mehr. Und
    // Aufgabe 6 hat im Blatt einen Countdown bekommen (Review zu #2314).
    tasks = [6];
    countdowns = [{ id: 6, source: 'task', title: 'Aufgabe 6', date: '2026-12-24', days_until: 59 }];
    log.length = 0;
    asked.length = 0;
    await opened.onChanged();
    await settle();

    nodeAssert.ok(asked.some((path) => path.startsWith('/dashboard')), 'Reichweite: der Abgleich hat die Uebersicht neu gefragt');
    nodeAssert.deepEqual(log.filter(([kind]) => kind === 'container'), [],
      'kein Schreiben in den Container - das waere das volle render() mit Skelett');
    nodeAssert.deepEqual(log.filter(([, what]) => what === 'skeleton'), [], 'kein Skelett nach einer Blatt-Aktion');
    nodeAssert.doesNotMatch(shellHtml, /data-task-id="5"/, 'die Flaeche zeigt den neuen Stand: Aufgabe 5 ist weg');
    nodeAssert.match(shellHtml, /data-task-id="6"/, 'und Aufgabe 6 steht noch');
    const collapsed = log.findIndex(([kind, id]) => kind === 'collapseRow' && id === '5');
    const redrawn = log.findIndex(([kind, what]) => kind === 'shell' && what === 'content');
    nodeAssert.ok(collapsed >= 0, 'die gehende Zeile schliesst per collapseRow');
    nodeAssert.ok(collapsed < redrawn, 'und zwar bevor die Flaeche ohne sie neu entsteht');
    nodeAssert.ok(!log.some(([kind, id]) => kind === 'collapseRow' && id === '6'), 'die bleibende Zeile schliesst nicht');
    nodeAssert.match(shellHtml, /data-widget-id="countdown"/,
      'ein im Blatt angelegter Countdown bringt seine Kachel mit - die Verfuegbarkeit kommt aus dem neuen Stand');

    // DW-P3-13: der 30-Minuten-Takt des Wetters. Dieselbe Antwort baut nichts
    // neu; eine neue genau einmal (Reichweite: der Takt zeichnet ueberhaupt).
    const weatherTick = ticks.find(([, ms]) => ms === 30 * 60 * 1000)?.[0];
    nodeAssert.equal(typeof weatherTick, 'function', 'Reichweite: der Wetter-Takt ist eingerichtet');
    log.length = 0;
    await weatherTick();
    await settle();
    nodeAssert.deepEqual(log.filter(([kind]) => kind === 'shell' || kind === 'container'), [],
      'gleiche Wetter-Antwort: kein Neuaufbau');
    weather = { ...weather, current: { ...weather.current, temp: 12 } };
    await weatherTick();
    await settle();
    nodeAssert.equal(log.filter(([kind, what]) => kind === 'shell' && what === 'content').length, 1,
      'neue Wetter-Antwort: die Flaeche zeichnet sie');
  } finally {
    controller.abort();
    for (const handle of timeouts) clearTimeout(handle);
    for (const handle of intervals) clearInterval(handle);
    for (const name of names) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete globalThis[name];
    }
  }
});

// --------------------------------------------------------
// U2 (DW p5b): "+ Neu" legt an, ohne die Uebersicht zu verlassen
// --------------------------------------------------------
// Pille und Speed-Dial wechselten ins Modul und klickten dort dessen FAB: die
// Uebersicht war weg, und nach dem Speichern stand man in der Liste. Jetzt
// oeffnen Aufgabe, Termin und Notiz das Formular ihres Moduls ueber der
// Uebersicht; nach dem Speichern gleicht sie still ab (kein render(), kein
// Skelett), und die neue Zeile zieht in ihrer Kachel ein. Einkauf hat kein
// Blatt (sein FAB oeffnet die Eingabezeile ueber der Liste) und bleibt der
// Weg ins Modul. Gemessen an der echten Seite: Klicks auf die Menuepunkte der
// Pille und die Ziele des Speed-Dials, die Module sind Stubs.
const beforeNewSheet = pendingTests.slice();
test('U2: "+ Neu" oeffnet das Anlegen-Blatt ueber der Uebersicht - kein navigate, danach stiller Abgleich mit der neuen Zeile', async () => {
  await Promise.allSettled(beforeNewSheet);
  const names = ['window', 'document', 'localStorage', 'location', 'history', 'MutationObserver', 'setTimeout', 'setInterval', 'CSS', 'ResizeObserver', '__apiStub', '__openNewSheet', '__expandIn'];
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const realSetTimeout = globalThis.setTimeout;
  const realSetInterval = globalThis.setInterval;
  const timeouts = [];
  const intervals = [];
  const log = [];
  const makeNode = (attrs = new Map()) => {
    const listeners = new Map();
    return {
      dataset: {}, style: {}, hidden: false, listeners,
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) ?? []), fn]); },
      removeEventListener() {},
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute: (name) => attrs.get(name) ?? null,
      removeAttribute(name) { attrs.delete(name); },
      hasAttribute: (name) => attrs.has(name),
      toggleAttribute() {},
      querySelector: () => null, querySelectorAll: () => [], closest: () => null,
      append() {}, appendChild() {}, prepend() {}, before() {}, remove() {},
      contains: () => false, focus() {},
      getClientRects: () => [{}],
      getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    };
  };
  let shellHtml = '';
  let rows = new Map();
  const shell = makeNode();
  const taskRows = () => [...shellHtml.matchAll(/class="list-row task-item"[^>]*? data-task-id="(\d+)"/g)].map(([, id]) => {
    if (!rows.has(id)) {
      const row = makeNode(new Map([['data-task-id', id]]));
      row.dataset.taskId = id;
      row.closest = (selector) => {
        if (selector.includes('data-widget-id')) return { dataset: { widgetId: 'tasks' } };
        if (selector === '#dashboard-shell') return shell;
        return row;
      };
      rows.set(id, row);
    }
    return rows.get(id);
  });
  Object.assign(shell, {
    ownerDocument: litDocument,
    replaceChildren(/** @type {any[]} */ ...nodes) {
      shellHtml = nodesMarkup(nodes); rows = new Map();
      if (nodes.length) log.push(['shell', /widget-skeleton/.test(shellHtml) ? 'skeleton' : 'content']);
    },
    insertAdjacentHTML(_position, html) { shellHtml += html; log.push(['shell', /widget-skeleton/.test(html) ? 'skeleton' : 'content']); },
    querySelectorAll: (selector) => (/data-task-id/.test(selector) ? taskRows() : []),
  });
  const container = Object.assign(makeNode(), {
    ownerDocument: litDocument,
    replaceChildren(/** @type {any[]} */ ...nodes) { log.push(['container']); shellHtml = nodesMarkup(nodes); rows = new Map(); },
    insertAdjacentHTML(_position, html) { shellHtml += html; },
    querySelector: (selector) => (selector === '#dashboard-shell' ? shell : null),
    querySelectorAll: (selector) => (/task-item\[data-task-id\]/.test(selector) ? taskRows() : []),
  });
  const inertDoc = () => {
    let html = '';
    return {
      body: { ownerDocument: litDocument, insertAdjacentHTML(_position, markup) { html += markup; }, prepend(/** @type {any[]} */ ...nodes) { html += nodesMarkup(nodes); } },
      querySelector: (selector) => {
        const id = /\[data-task-id="(\d+)"\]/.exec(selector)?.[1];
        return id && html.includes(`data-task-id="${id}"`) ? {} : null;
      },
    };
  };
  // Der Speed-Dial lebt in der Shell-Layer; findPageFab findet ihn per Id.
  const routes = ['/tasks', '/calendar', '/shopping', '/notes'];
  const dialItems = routes.map((route) => Object.assign(makeNode(), { dataset: { route } }));
  const fabActions = Object.assign(makeNode(), { querySelectorAll: (sel) => (sel === '[data-route]' ? dialItems : []) });
  const fabGroup = Object.assign(makeNode(), { querySelector: (sel) => (sel === '#fab-actions' ? fabActions : null) });
  const fabMain = Object.assign(makeNode(), {
    id: 'fab-main',
    closest: (sel) => (sel === '.page-fab-group' ? fabGroup : null),
    focus() { log.push(['focus', 'fab-main']); },
  });
  const pageFabs = new Map([['fab-main', fabMain]]);
  for (const id of ['fab-new-task', 'fab-new-event', 'fab-new-item', 'fab-new-note']) {
    pageFabs.set(id, Object.assign(makeNode(), { click() { log.push(['click', id]); } }));
  }

  let tasks = [5];
  const visited = [];
  const opened = [];
  const user = /** @type {SessionUser} */ ({ id: 1, role: 'admin', display_name: 'Anna' });
  const globals = {
    window: Object.assign(makeNode(), {
      yuvomi: { showToast() {}, isModuleDisabled: () => false, replacePageFab() {}, navigate: async (route) => { visited.push(route); log.push(['navigate', route]); } },
      requestAnimationFrame: () => 0, cancelAnimationFrame() {},
      innerWidth: 390, innerHeight: 844,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    }),
    document: Object.assign(makeNode(), {
      documentElement: makeNode(), body: makeNode(), hidden: false, activeElement: null,
      createElement: () => makeNode(),
      getElementById: (id) => pageFabs.get(id) ?? null,
      implementation: { createHTMLDocument: () => inertDoc() },
    }),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { pathname: '/', search: '', hash: '', href: 'http://overview.test/' },
    history: { state: null, pushState() {}, replaceState() {}, back() {}, go() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    setTimeout: (...args) => { const handle = realSetTimeout(...args); timeouts.push(handle); return handle; },
    setInterval: (...args) => { const handle = realSetInterval(...args); intervals.push(handle); return handle; },
    CSS: { escape: (value) => String(value), supports: () => false },
    __apiStub: {
      get: async (path) => {
        if (path === '/preferences') return { data: { dashboard_widgets: [{ id: 'tasks', visible: true, order: 0, size: '1x2' }] } };
        if (path.startsWith('/dashboard')) {
          return { urgentTasks: tasks.map((id) => ({ id, title: `Aufgabe ${id}`, status: 'open', priority: 'high', due_date: null })), openTaskCount: tasks.length, upcomingEvents: [], users: [], countdowns: [] };
        }
        return { data: null };
      },
    },
    __openNewSheet: async (route, opts) => {
      log.push(['sheet', route]);
      opened.push({ route, opts });
      if (route === '/notes' && globalThis.__sheetFails) throw new Error('offline');
    },
    __expandIn: (el) => { log.push(['expandIn', el?.dataset?.taskId ?? null]); },
  };
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  const settle = async () => { for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
  const controller = new AbortController();
  try {
    const { render, __test } = await import('../public/pages/dashboard/index.ts');
    // Ohne gemerkten Stand: der Test davor hinterlaesst einen frischen (R21,
    // _overviewMemo), und mit ihm zeichnete der Aufbau zuerst dessen Zeilen und
    // holte die eigenen erst in der stillen Nachfrage - auf einem langsamen
    // Runner nach `settle()` (CI #2349, Node 22).
    __test.setOverviewMemo(null);
    await render(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)), { user, signal: controller.signal });
    await settle();
    nodeAssert.match(shellHtml, /data-task-id="5"/, 'Reichweite: die Aufgabenkachel steht');

    // 1. Pille: der Menuepunkt im Seiten-Container (nicht der Griff der Popover-Mechanik).
    const pillClick = (container.listeners.get('click') ?? []).find((fn) => fn.name !== 'onItemClick');
    nodeAssert.equal(typeof pillClick, 'function', 'Reichweite: die Pille ist verdrahtet');
    for (const route of routes) {
      const item = { dataset: { newRoute: route }, closest: () => null };
      await pillClick({ target: { closest: (sel) => (sel === '[data-new-route]' ? item : null) } });
    }
    await settle();
    nodeAssert.deepEqual(opened.map((o) => o.route), ['/tasks', '/calendar', '/notes'],
      'Pille: Aufgabe, Termin und Notiz oeffnen ihr Blatt ueber der Uebersicht');
    nodeAssert.deepEqual(visited, ['/shopping'], 'Pille: kein navigate beim Anlegen - nur Einkauf wechselt ins Modul');
    nodeAssert.ok(log.some(([kind, id]) => kind === 'click' && id === 'fab-new-item'), 'Einkauf: dort oeffnet sein FAB die Eingabezeile');
    for (const { route, opts } of opened) {
      nodeAssert.equal(opts.user, user, `${route}: das Blatt kennt den angemeldeten Menschen`);
      nodeAssert.equal(opts.signal?.aborted, false, `${route}: das Blatt bekommt das Signal der Seite (geliehenes Seitenblatt)`);
      nodeAssert.equal(typeof opts.onChanged, 'function', `${route}: das Blatt bekommt ein onChanged`);
    }
    const firstSheet = log.findIndex(([kind]) => kind === 'sheet');
    nodeAssert.ok(firstSheet > 0 && log[firstSheet - 1][0] === 'focus', 'der Fokus steht vor dem Oeffnen auf "+ Neu" - Abbrechen fuehrt dorthin zurueck');

    // 2. Speed-Dial: dieselben Wege.
    opened.length = 0;
    visited.length = 0;
    for (const el of dialItems) {
      const go = el.listeners.get('click')?.[0];
      nodeAssert.equal(typeof go, 'function', `Speed-Dial: ${el.dataset.route} ist verdrahtet`);
      await go();
    }
    await settle();
    nodeAssert.deepEqual(opened.map((o) => o.route), ['/tasks', '/calendar', '/notes'], 'Speed-Dial: dieselben drei Blaetter');
    nodeAssert.deepEqual(visited, ['/shopping'], 'Speed-Dial: kein navigate beim Anlegen');

    // 3. Ein Blatt, das nicht laedt, verschliesst das Anlegen nicht: der Weg ins Modul.
    visited.length = 0;
    globalThis.__sheetFails = true;
    const origError = console.error;
    console.error = () => {};
    try {
      await pillClick({ target: { closest: (sel) => (sel === '[data-new-route]' ? { dataset: { newRoute: '/notes' }, closest: () => null } : null) } });
      await settle();
    } finally {
      console.error = origError;
      delete globalThis.__sheetFails;
    }
    nodeAssert.deepEqual(visited, ['/notes'], 'scheitert das Blatt, fuehrt der Tipp ins Modul');
    nodeAssert.ok(log.some(([kind, id]) => kind === 'click' && id === 'fab-new-note'), 'und oeffnet dort das Anlegen');

    // 4. Gespeichert: der stille Abgleich, kein render(), kein Skelett, die neue Zeile zieht ein.
    const { opts } = opened[0];
    tasks = [5, 7];
    log.length = 0;
    await opts.onChanged();
    await settle();
    nodeAssert.deepEqual(log.filter(([kind]) => kind === 'container'), [], 'kein Schreiben in den Container - das waere das volle render() mit Skelett');
    nodeAssert.deepEqual(log.filter(([, what]) => what === 'skeleton'), [], 'kein Skelett nach dem Anlegen');
    nodeAssert.match(shellHtml, /data-task-id="7"/, 'die neue Aufgabe steht in ihrer Kachel');
    nodeAssert.deepEqual(log.filter(([kind]) => kind === 'expandIn'), [['expandIn', '7']], 'nur die neue Zeile zieht ein, die bleibende nicht');
    nodeAssert.deepEqual(log.filter(([kind]) => kind === 'navigate'), [], 'und niemand hat navigiert');
  } finally {
    controller.abort();
    for (const handle of timeouts) clearTimeout(handle);
    for (const handle of intervals) clearInterval(handle);
    for (const name of names) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete globalThis[name];
    }
  }
});

const beforeArriving = pendingTests.slice();
test('U2: rowsArriving - neu sind Kachelzeilen, die vorher fehlten; das Heute-Blatt passt sich nur ein, und mehr als drei sind ein neuer Stand', async () => {
  await Promise.allSettled(beforeArriving);
  const savedCss = Object.getOwnPropertyDescriptor(globalThis, 'CSS');
  Object.defineProperty(globalThis, 'CSS', { value: { escape: (v) => String(v) }, configurable: true, writable: true });
  try {
    const { __test } = await import('../public/pages/dashboard/index.ts');
    const fakeShell = (spec) => {
      const shell = {};
      const rowsOf = spec.map(([id, inTile]) => {
        const attrs = new Map([['data-task-id', String(id)]]);
        const row = {
          dataset: { taskId: String(id) }, hidden: false,
          getAttribute: (n) => attrs.get(n) ?? null, hasAttribute: (n) => attrs.has(n),
          getClientRects: () => [{}], contains: () => false,
        };
        row.closest = (sel) => {
          if (sel.includes('data-widget-id')) return inTile ? { dataset: { widgetId: 'tasks' } } : null;
          if (sel === '#dashboard-shell') return shell;
          return row;
        };
        return row;
      });
      shell.querySelectorAll = () => rowsOf;
      return /** @type {Element} */ (/** @type {unknown} */ (shell));
    };
    const known = __test.shownRowKeys(fakeShell([[1, true], [2, true], [9, false]]));
    nodeAssert.equal(known.size, 2, 'das Heute-Blatt zaehlt nicht mit');
    const arriving = __test.rowsArriving(fakeShell([[1, true], [2, true], [3, true], [9, false], [10, false]]), known);
    nodeAssert.deepEqual(arriving.map((r) => r.dataset.taskId), ['3'], 'neu ist die Kachelzeile 3 - die nachgerueckte Zeile 10 im Heute-Blatt nicht');
    const many = __test.rowsArriving(fakeShell([[1, true], [3, true], [4, true], [5, true], [6, true]]), known);
    nodeAssert.deepEqual(many, [], 'vier neue Zeilen sind ein neuer Stand, kein Ankommen');
    nodeAssert.deepEqual(__test.rowsArriving(fakeShell([[3, true]]), new Set()), [], 'ohne Vorher kein Ankommen (erster Aufbau)');
  } finally {
    if (savedCss) Object.defineProperty(globalThis, 'CSS', savedCss);
    else delete globalThis.CSS;
  }
});

// --------------------------------------------------------
// DW-P2-5: Das Skelett hat die Form der Seite
// --------------------------------------------------------
// Es zeichnete zwei Balken und gleich darunter das Raster - kein Gruss, kein
// Heute-Blatt; am Telefon stand das Skelett-Raster bei y 80 und der Inhalt
// bei y 720. Und seine Kacheln kamen aus der Anordnung, nicht aus dem, was das
// Raster gezeichnet hat: eine Kachel ohne Inhalt oder mit abgeschaltetem
// Modul stand im Skelett und verschob beim Laden alles dahinter.
const beforeSkeletonForm = pendingTests.slice();
test('DW-P2-5: das Skelett traegt Kopf und Heute-Blatt, seine Kacheln sind die gezeichneten', async () => {
  await Promise.allSettled(beforeSkeletonForm);
  const names = ['window', 'localStorage'];
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const store = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  } });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: {
    innerWidth: 390, innerHeight: 844,
    yuvomi: { isModuleDisabled: (mod) => mod === 'notes' },
  } });
  try {
    const { __test } = await import('../public/pages/dashboard/index.ts');
    const hint = await import('../public/utils/dashboard-layout-hint.ts');
    const user = /** @type {DashboardUser} */ ({ display_name: 'Linda Johnson' });

    // 1. Die Form: Kopfband mit Datum, Gruss und Werkzeugen, darunter das
    //    Blatt mit Kopf und Zeilen - in den Klassen des echten Kopfs.
    const skeleton = markupOf(__test.renderDashboardSkeleton(user));
    for (const cls of ['dashboard-masthead dashboard-masthead--skeleton', 'dashboard-overview__header', 'dashboard-overview__date',
      'dashboard-overview__title', 'dashboard-overview__tools', 'today-cockpit today-cockpit--skeleton', 'today-cockpit__header', 'today-cockpit-card--skeleton']) {
      nodeAssert.ok(skeleton.includes(cls), `das Skelett traegt ${cls}`);
    }
    nodeAssert.match(/<section[^>]*dashboard-masthead--skeleton[^>]*>/.exec(skeleton)?.[0] ?? '', /\saria-hidden="true"/, 'die Platzhalter sprechen nicht');
    nodeAssert.ok(skeleton.indexOf('dashboard-masthead--skeleton') < skeleton.indexOf('class="dashboard__grid"'), 'Kopf vor dem Raster');

    // 2. Die gemerkte Hoehe des Bands steht am Band; ohne Blatt kein Blatt.
    hint.rememberHeadHint('390x844', 692.4, true);
    nodeAssert.deepEqual(hint.headHint('390x844'), { px: 692, sheet: true });
    nodeAssert.match(markupOf(__test.renderDashboardSkeleton(user, { head: hint.headHint('390x844') })), /--skeleton-head-size: 692px/);
    const slim = markupOf(__test.renderDashboardSkeleton(user, { head: { px: 120, sheet: false } }));
    nodeAssert.ok(!slim.includes('today-cockpit'), 'ein Band ohne Blatt zeichnet keins');
    nodeAssert.ok(slim.includes('dashboard-masthead--slim'));
    store.set('yuvomi-dash-head-hint', JSON.stringify({ '390x844': { px: '"><b>', sheet: true } }));
    nodeAssert.equal(hint.headHint('390x844'), null, 'nur eine Zahl wird zum Wert');
    hint.forgetLayoutHint();
    nodeAssert.equal(store.has('yuvomi-dash-head-hint'), false, 'beim Abmelden geht auch die Kopfhoehe');

    // 3. Die Kacheln des Skeletts sind die, die das Raster gezeichnet hat -
    //    gemerkt ueber denselben Aufruf wie im Aufbau (rememberGridHint).
    const cfg = [
      { id: 'family', visible: true, order: 0, size: '1x2' },
      { id: 'notes', visible: true, order: 1, size: '2x1' },     // Modul aus
      { id: 'countdown', visible: true, order: 2, size: '1x1' }, // ohne Countdowns nicht verfuegbar
      { id: 'calendar', visible: true, order: 3, size: '1x2', options: { limit: 12 } },
      { id: 'clock', visible: true, order: 4, size: '1x1' },
      { id: 'tasks', visible: false, order: 5, size: '1x1' },
    ];
    const drawn = [];
    const grid = markupOf(__test.renderDashboardLayout(cfg, { users: /** @type {OverviewMember[]} */ ([{ id: 1 }, { id: 2 }]), upcomingEvents: [], urgentTasks: [] }, null, 'EUR', { drawn }));
    __test.rememberGridHint(drawn, cfg);
    const wrappers = (html) => [...html.matchAll(/<div class="widget-wrapper (widget-size--[0-9x]+)[^"]*"[^>]*?(data-list-rows="\d+")?[\s>]/g)].map((m) => `${m[1]} ${m[2] ?? ''}`.trim());
    const drawnTiles = wrappers(grid);
    nodeAssert.ok(drawnTiles.length >= 2 && drawnTiles.length < 5, `Vorbedingung: das Raster laesst Kacheln aus (${drawnTiles.join(', ')})`);
    nodeAssert.deepEqual(wrappers(markupOf(__test.renderDashboardSkeleton(user))), drawnTiles, 'Skelett = gezeichnetes Raster');
  } finally {
    for (const name of names) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete globalThis[name];
    }
  }
});

// DW-P2-1 (PLAN p4): jede Anpassen-Geste baute die ganze Uebersicht neu -
// gemessen bei 4x CPU 120-240 ms je Tipp. Jetzt patcht sie die betroffene
// Kachel; der Neuaufbau gehoert dem Moduswechsel (Betreten, Speichern,
// Abbrechen) und dem Laden.
const beforeGestures = pendingTests.slice();
test('DW-P2-1: eine Anpassen-Geste ruft rebuildDashboard nicht, sie haengt Knoten um', async () => {
  await Promise.allSettled(beforeGestures);
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const cfg = /** @type {WidgetConfig[]} */ (['birthdays', 'clock', 'tasks', 'notes'].map((id, order) => ({ id, visible: true, order, size: '1x1' })));
  const ids = (/** @type {WidgetConfig[]} */ list) => list.map((w) => w.id).join(',');
  /** @type {string[]} */
  const log = [];
  await withStage(OVERVIEW_STAGE, async () => {
    // 1. Jede Geste geht ueber den Patch, keine ueber den Neuaufbau: Groesse,
    //    Optionen, Aus, Ein, Kopfband, Umordnen per Knopf, aus dem Menue der
    //    Kachel (U7), per Pfeiltaste am Griff und per Ziehen (DW-P2-3) - die
    //    vier Wege des Umordnens legen ueber dieselbe Reihenfolge-Rechnung.
    /** @type {any} */
    let sortable = null;
    /** @type {any} */ (globalThis).__openWidgetOptionsStub = async () => ({ limit: 12 });
    /** @type {any} */ (globalThis).__makeSortableStub = async (/** @type {any} */ _el, /** @type {any} */ opts) => { sortable = opts; return { destroy() {} }; };
    const { ses, grid, shell, container, abort } = await gestureSession(cfg, { widgetConfig: cfg }, log);
    ses.patchCustomize = () => log.push('patch');
    ses.syncGridHint = () => {};
    shell.contains = () => true;
    ses.wireDashboardEditMode();
    for (let i = 0; i < 10 && !sortable; i += 1) await new Promise((resolve) => setImmediate(resolve));
    const [click] = shell.listeners.get('click') ?? [];
    const [keydown] = grid.listeners.get('keydown') ?? [];
    nodeAssert.ok(click && keydown && sortable, 'Reichweite: Leisten, Tastatur und Ziehen sind verdrahtet');
    // Gezogen wird die Kachel, und nur an ihrem Griff (DW-P2-3); kein natives Drag-and-Drop daneben.
    const tile = (await import('./fake-dom.js')).parseHtml(markupOf(__test.renderWidgetWrapper(cfg[3], (await import('lit-html')).html`<div class="widget"></div>`, { editing: true, index: 0, total: 2 }))).children[0];
    nodeAssert.ok(tile.matches(sortable.draggable), 'die Kachel ist ziehbar');
    nodeAssert.deepEqual(tile.querySelectorAll('*').filter((/** @type {any} */ el) => el.matches(sortable.handle)).map((/** @type {any} */ el) => el.hasAttribute('data-widget-drag-handle')), [true], 'am Griff, nicht an der ganzen Kachel');
    nodeAssert.deepEqual([...grid.listeners.keys(), ...shell.listeners.keys()].filter((/** @type {string} */ type) => /^(drag|drop$|touch)/.test(type)), [], 'kein zweiter Drag');
    const wrapper = (/** @type {string} */ id) => grid.children.find((/** @type {any} */ el) => el.dataset.widgetId === id);
    /** @param {Record<string, string>} attrs @param {{ menu?: boolean }} [where] */
    const button = (attrs, { menu = false } = {}) => {
      const btn = element({ disabled: false, dataset: {} });
      for (const [name, value] of Object.entries(attrs)) {
        btn.setAttribute(name, value);
        btn.dataset[name.slice(5).replace(/-([a-z])/g, (/** @type {string} */ _, /** @type {string} */ c) => c.toUpperCase())] = value;
      }
      const popover = menu ? element({ id: 'menu-1', hidePopover() {} }) : null;
      btn.matches = (/** @type {string} */ sel) => sel.split(',').some((part) => {
        const p = part.trim();
        if (p.startsWith('.popover-menu ')) return menu && btn.hasAttribute(/\[([\w-]+)\]/.exec(p)?.[1] ?? '');
        return btn.hasAttribute(/\[([\w-]+)\]/.exec(p)?.[1] ?? '');
      });
      btn.closest = (/** @type {string} */ sel) => (sel === '.popover-menu' ? popover : sel === '.widget-wrapper' ? wrapper(attrs['data-widget-id'] ?? attrs['data-widget-hide'] ?? '') ?? null : null);
      return btn;
    };
    /** @param {any} btn */
    const press = async (btn) => { log.length = 0; click({ target: { closest: () => btn } }); await new Promise((resolve) => setImmediate(resolve)); return [...log]; };
    nodeAssert.deepEqual(await press(button({ 'data-widget-size-preset': '2x1', 'data-widget-id': 'clock' })), ['patch'], 'Groesse patcht');
    nodeAssert.equal(ses.widgetConfig.find((/** @type {WidgetConfig} */ w) => w.id === 'clock').size, '2x1');
    nodeAssert.deepEqual(await press(button({ 'data-widget-options': 'tasks' })), ['patch'], 'Optionen patchen');
    nodeAssert.deepEqual(ses.widgetConfig.find((/** @type {WidgetConfig} */ w) => w.id === 'tasks').options, { limit: 12 });
    nodeAssert.deepEqual(await press(button({ 'data-widget-hide': 'notes' })), ['patch'], 'Aus patcht');
    nodeAssert.deepEqual(await press(button({ 'data-widget-show': 'notes' })), ['patch'], 'Ein patcht');
    nodeAssert.deepEqual(await press(button({ 'data-glance-hide': '' })), ['patch'], 'das Kopfband patcht');
    nodeAssert.equal(ses.glanceVisible, false);
    nodeAssert.deepEqual(await press(button({ 'data-widget-move': 'down', 'data-widget-id': 'birthdays' })), ['patch'], 'Umordnen per Knopf patcht');
    nodeAssert.equal(ids(ses.widgetConfig), 'clock,birthdays,tasks,notes', 'nach hinten: hinter die Nachbarin');
    ses.widgetConfig = cfg;
    nodeAssert.deepEqual(await press(button({ 'data-widget-move': 'down', 'data-widget-id': 'tasks' }, { menu: true })), ['patch'], 'U7: aus dem Menue der Kachel patcht');
    nodeAssert.equal(ids(ses.widgetConfig), 'birthdays,clock,notes,tasks', 'U7: derselbe Weg wie der Knopf');
    ses.widgetConfig = cfg;
    log.length = 0;
    const handle = element({ closest: (/** @type {string} */ sel) => (sel === '[data-widget-drag-handle]' ? handle : wrapper('clock')) });
    keydown({ key: 'ArrowUp', target: { closest: () => handle }, preventDefault() {} });
    nodeAssert.deepEqual([log.join(), ids(ses.widgetConfig)], ['patch', 'clock,birthdays,tasks,notes'], 'Pfeiltaste am Griff: derselbe Weg');
    ses.widgetConfig = cfg;
    // SortableJS hat die Kachel beim Ablegen schon umgehaengt; der Stand folgt ihrem Platz.
    grid.moveBefore(wrapper('notes'), wrapper('clock'));
    log.length = 0;
    sortable.onEnd({ item: wrapper('notes') });
    nodeAssert.deepEqual([log.join(), ids(ses.widgetConfig)], ['patch', 'birthdays,notes,clock,tasks'], 'Ablegen nach dem Ziehen: derselbe Weg');

    // 2. Der Lueckenhinweis uebernimmt seinen Vorschlag ueber den Patch.
    const apply = element();
    const find = container.querySelector;
    container.querySelector = (/** @type {string} */ sel) => (sel.includes('[data-grid-hint-apply]') ? apply : sel === '.dashboard-grid-hint' ? null : find(sel));
    ses.applyGridHint(grid, { suggestion: { id: 'birthdays', size: '2x1' } });
    const [take] = apply.listeners.get('click') ?? [];
    log.length = 0;
    take({ currentTarget: { dataset: { widgetId: 'birthdays', size: '2x1' } } });
    nodeAssert.deepEqual(log, ['patch'], 'der Lueckenhinweis patcht');
    nodeAssert.equal(ses.widgetConfig.find((/** @type {WidgetConfig} */ w) => w.id === 'birthdays').size, '2x1');
    abort();

    // 3. Der Patch selbst: erst messen, dann umhaengen, dann alles lesen,
    //    dann gleiten - und keine Flaeche neu, kein Neuaufbau.
    log.length = 0;
    const real = await gestureSession(cfg, { widgetConfig: cfg }, log);
    /** @type {any} */ (globalThis).getComputedStyle = gestureStyle(real.grid);
    real.ses.planGridHint = () => { log.push('plan'); return null; };
    real.ses.widgetConfig = [cfg[1], cfg[0], cfg[2], cfg[3]].map((w, order) => ({ ...w, order }));
    log.length = 0;
    real.ses.patchCustomize();
    const first = (/** @type {string} */ kind) => log.findIndex((e) => e.startsWith(kind));
    const last = (/** @type {string} */ kind) => log.map((e) => e.split(' ')[0]).lastIndexOf(kind);
    nodeAssert.deepEqual(real.grid.children.map((/** @type {any} */ el) => el.dataset.widgetId).join(), 'clock,birthdays,tasks,notes', 'die Kacheln haengen um');
    nodeAssert.ok(first('rect') > -1 && first('rect') < first('move') && last('rect') > last('move') && first('plan') > last('rect') && first('animate') > first('plan'),
      `erst messen, dann umhaengen, dann alles lesen, dann gleiten (${log.join(', ')})`);
    nodeAssert.deepEqual(log.filter((e) => e === 'rebuild' || e === 'draw' || e.startsWith('gone')), [], 'der Patch zeichnet die Flaeche nicht neu');
    real.abort();
  }).finally(() => {
    delete /** @type {any} */ (globalThis).__openWidgetOptionsStub;
    delete /** @type {any} */ (globalThis).__makeSortableStub;
  });

  // Umhaengen statt neu bauen: nur, was nicht an seinem Platz steht, wandert -
  // per moveBefore, wenn der Knoten schon im Dokument haengt.
  const calls = [];
  const parent = { children: [] };
  const node = (id, connected = true) => ({
    id,
    isConnected: connected,
    remove() { parent.children.splice(parent.children.indexOf(this), 1); calls.push(`remove ${id}`); },
  });
  const put = (kind) => (n, ref) => {
    const from = parent.children.indexOf(n);
    if (from > -1) parent.children.splice(from, 1);
    parent.children.splice(ref ? parent.children.indexOf(ref) : parent.children.length, 0, n);
    n.isConnected = true;
    calls.push(`${kind} ${n.id}`);
  };
  parent.moveBefore = put('move');
  parent.insertBefore = put('insert');
  const [a, b, c, gone] = ['a', 'b', 'c', 'gone'].map((id) => node(id));
  parent.children.push(a, b, c, gone);
  __test.arrangeChildren(/** @type {Element} */ (/** @type {unknown} */ (parent)), /** @type {Element[]} */ (/** @type {unknown} */ ([b, a, c])));
  nodeAssert.deepEqual(parent.children.map((n) => n.id), ['b', 'a', 'c']);
  nodeAssert.deepEqual(calls, ['remove gone', 'move b'], 'ein Tausch ist EINE Bewegung, die gegangene Kachel geht');
  calls.length = 0;
  const fresh = node('fresh', false);
  __test.arrangeChildren(/** @type {Element} */ (/** @type {unknown} */ (parent)), /** @type {Element[]} */ (/** @type {unknown} */ ([b, fresh, a, c])));
  nodeAssert.deepEqual(parent.children.map((n) => n.id), ['b', 'fresh', 'a', 'c']);
  nodeAssert.deepEqual(calls, ['insert fresh'], 'ein neuer Knoten haengt nicht im Dokument: klassisch eingefuegt');
  calls.length = 0;
  delete parent.moveBefore;
  __test.arrangeChildren(/** @type {Element} */ (/** @type {unknown} */ (parent)), /** @type {Element[]} */ (/** @type {unknown} */ ([fresh, b, a, c])));
  nodeAssert.deepEqual(calls, ['insert fresh'], 'ohne moveBefore (Safari) der klassische Weg');

  // Was eine Kachel neu zeichnen laesst: Groesse oder Optionen, nicht die Reihenfolge.
  nodeAssert.equal(__test.tileDrawKey(/** @type {WidgetConfig} */ ({ id: 'x', size: '1x1', order: 3 })), __test.tileDrawKey(/** @type {WidgetConfig} */ ({ id: 'x', size: '1x1', order: 0 })));
  nodeAssert.notEqual(__test.tileDrawKey(/** @type {WidgetConfig} */ ({ size: '1x1' })), __test.tileDrawKey(/** @type {WidgetConfig} */ ({ size: '2x1' })));
  nodeAssert.notEqual(__test.tileDrawKey(/** @type {WidgetConfig} */ ({ size: '1x1' })), __test.tileDrawKey(/** @type {WidgetConfig} */ ({ size: '1x1', options: { limit: 12 } })));
});

// --------------------------------------------------------
// DW p7 (Nachtrag p5b): ein Termin, der ueber der Uebersicht bearbeitet wird,
// leiht calendar.css fuer die Lebenszeit der Uebersicht. Dafuer muss ihr
// Signal bis zum Blatt reichen - am echten Weg: die Zeile in wireLinks.
// --------------------------------------------------------
const beforeEventSignal = pendingTests.slice();
test('DW p7: eine Terminzeile reicht das Signal der Uebersicht an openEventById (calendar.css fuer das Formular)', async () => {
  await Promise.allSettled(beforeEventSignal);
  const names = ['window', '__openEventById'];
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const listeners = new Map();
  const row = {
    tagName: 'DIV', id: '', dataset: { route: '/calendar?open=7&date=2026-10-23' },
    closest: () => null,
    addEventListener(type, fn) { listeners.set(type, fn); },
  };
  const container = { querySelectorAll: (sel) => (sel === '[data-route]' ? [row] : []), querySelector: () => null, addEventListener() {} };
  let got = null;
  Object.defineProperty(globalThis, 'window', { value: { yuvomi: { navigate() {}, showToast() {} }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) }, configurable: true, writable: true });
  Object.defineProperty(globalThis, '__openEventById', { value: async (id, opts) => { got = { id, opts }; }, configurable: true, writable: true });
  try {
    const { __test } = await import('../public/pages/dashboard/index.ts');
    const page = new AbortController();
    __test.wireLinks(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)), () => {}, { user: /** @type {DashboardUser} */ ({ id: 1 }), signal: page.signal });
    nodeAssert.equal(typeof listeners.get('click'), 'function', 'Reichweite: die Terminzeile ist verdrahtet');
    await listeners.get('click')();
    nodeAssert.equal(got?.id, '7', 'der Termin oeffnet ueber der Uebersicht');
    nodeAssert.equal(got?.opts?.signal, page.signal, 'mit dem Signal der Uebersicht - daran haengt das geliehene calendar.css');
  } finally {
    for (const name of names) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete globalThis[name];
    }
  }
  // Und der Aufbau der Seite reicht es herein: eine Terminzeile in der
  // gezeichneten Flaeche oeffnet ihr Blatt mit dem Signal der Uebersicht.
  // (Im Anpassen-Modus - der Geste, die nur das Heute-Blatt neu zeichnet -
  // oeffnet eine Terminzeile kein Blatt: links.ts navigiert dort, ein Signal
  // waere wirkungslos.)
  /** @type {any} */
  let opened = null;
  const eventRow = element({ tagName: 'DIV', id: '', dataset: { route: '/calendar?open=9&date=2026-10-23' } });
  await withStage({ ...OVERVIEW_STAGE, globals: { __openEventById: async (/** @type {string} */ id, /** @type {any} */ opts) => { opened = { id, opts }; } } }, async () => {
    const { ses, container } = await overviewSession({ steps: ['draw', 'grid'] });
    container.querySelectorAll = (/** @type {string} */ sel) => (sel === '[data-route]' ? [eventRow] : []);
    ses.wireDashboardEditMode = () => {};
    ses.rebuildDashboard([]);
    const clicks = eventRow.listeners.get('click') ?? [];
    nodeAssert.equal(clicks.length, 1, 'Reichweite: der Aufbau verdrahtet die Terminzeile');
    await clicks[0]();
    nodeAssert.equal(opened?.id, '9', 'der Termin oeffnet ueber der Uebersicht');
    nodeAssert.equal(opened?.opts?.signal, ses.signal, 'mit dem Signal der Uebersicht - daran haengt das geliehene calendar.css');
  });
});

/* U14: eine gestreckte Kachel zeigt weitere geladene Zeilen - dafuer liefert
 * der Server den Vorrat ueber die hohe Fassung hinaus, wo das billig ist:
 * Geburtstage acht (die Liste ist sortiert im Speicher), die groessten
 * Ausgabenkategorien fuenf (dieselbe Gruppierung). */
// Erst nach allen anderen: die Tests teilen eine Datenbank und laufen
// nebeneinander, zehn Geburtstage mehr verschoeben deren Zaehlungen.
const othersFirst = pendingTests.slice();
test('U14: der Server liefert Geburtstage und Ausgabenkategorien ueber die hohe Kachel hinaus', async () => {
  await Promise.allSettled(othersFirst);
  const { get } = await import('../server/db.js');
  const { createCalendarApp } = await import('./calendar-app.js');
  const routeDb = get();
  const cleanup = () => {
    routeDb.prepare("DELETE FROM reminders WHERE created_by IN (SELECT id FROM users WHERE username LIKE 'dashboard-u14-%')").run();
    routeDb.prepare("DELETE FROM calendar_events WHERE created_by IN (SELECT id FROM users WHERE username LIKE 'dashboard-u14-%')").run();
    routeDb.prepare("DELETE FROM birthdays WHERE created_by IN (SELECT id FROM users WHERE username LIKE 'dashboard-u14-%')").run();
    routeDb.prepare("DELETE FROM budget_entries WHERE created_by IN (SELECT id FROM users WHERE username LIKE 'dashboard-u14-%')").run();
    routeDb.prepare("DELETE FROM users WHERE username LIKE 'dashboard-u14-%'").run();
  };
  cleanup();
  const owner = routeDb.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-u14-owner', 'Owner', 'x', '#007AFF', 'admin')
  `).run().lastInsertRowid;
  for (let i = 0; i < 10; i += 1) {
    routeDb.prepare('INSERT INTO birthdays (name, birth_date, created_by) VALUES (?, ?, ?)')
      .run(`U14 Anlass ${i}`, `2000-${String(1 + (i % 12)).padStart(2, '0')}-1${i % 9}`, owner);
  }
  const month = today.slice(0, 7);
  ['housing', 'food', 'transport', 'health', 'leisure', 'education'].forEach((category, i) => {
    routeDb.prepare(`INSERT INTO budget_entries (title, amount, category, subcategory, date, created_by)
      VALUES (?, ?, ?, '', ?, ?)`).run(`U14 ${category}`, -(600 - i * 50), category, `${month}-0${1 + i}`, owner);
  });
  const app = await createCalendarApp({
    mount: ['dashboard'],
    auth: (req, _res, next) => { req.authUserId = owner; req.session = { userId: owner }; next(); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const body = await (await fetch(`http://127.0.0.1:${server.address().port}/api/v1/dashboard/`)).json();
    nodeAssert.equal(body.birthdays.length, 8, 'acht Geburtstage: fuenf fuer die hohe Kachel, drei fuer den gestreckten Platz');
    nodeAssert.ok(body.birthdayTotal >= 10, 'die Gesamtzahl bleibt die ganze');
    nodeAssert.equal(body.budget.topExpenses.length, 5, 'fuenf Kategorien: drei fuer die hohe Kachel, zwei fuer den gestreckten Platz');
  } finally {
    server.close();
    cleanup();
  }
});

// --------------------------------------------------------
// U15 (Review p11, Ulas 2026-10-27): DIE KENNZAHLREIHE HAT EINE REGEL FUER
// SPALTEN UND HOEHE. Das Modell rechnete vier Kacheln je Reihe breit und zwei
// schmal, das Stylesheet legte Spalten nach Breite an (auto-fit, 160px): eine
// 684px breite Reihe (1320px-Fenster, drei Rasterspalten) stand in drei
// Spalten und zwei Kachelreihen, 308 statt 120px. Und bei vier Kacheln brachen
// Modulname und Notiz um (150 statt 119px) - im Anpassen-Modus abgeschnitten.
// Jetzt sagt die Reihe dem Stylesheet ihre Spaltenzahl (`--metric-cols`, aus
// derselben Funktion wie die Hoehe), und Name und Notiz stehen ab 768px in
// einer Zeile (wie U13 fuer Kachelzeilen).
// --------------------------------------------------------
test('U15: Kennzahlreihe - Spalten und Hoehe aus einer Regel, Name und Notiz ab 768px einzeilig', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  global.window ??= { yuvomi: null };
  const data = {
    birthdays: [{ days_until: 3, name: 'Anna', kind: 'birthday' }],
    pinnedNotes: [{ id: 1, pinned: 1 }], pinnedNotesCount: 1,
    health: { hasMeds: true, dosesTotal: 3, dosesTaken: 1, nextDose: null },
    rewards: { view: 'approver', pending: 2, standings: [] },
  };
  const variants = [
    ['birthdays', 'pinnedNotes', 'pinnedNotesCount'],
    ['birthdays', 'pinnedNotes', 'pinnedNotesCount', 'health'],
    ['birthdays', 'pinnedNotes', 'pinnedNotesCount', 'health', 'rewards'],
  ];
  const card = Math.ceil(119 / widgets.TILE_GEOMETRY.unit);
  for (const keys of variants) {
    const subset = Object.fromEntries(keys.map((key) => [key, data[key]]));
    const keep = keys.filter((key) => key !== 'pinnedNotesCount');
    for (const size of ['1x1', '1x2', '2x1', '2x2']) {
      const html = markupOf(__test.renderMetricTiles(subset, 'EUR', new Set(), new Set(), size));
      const n = (html.match(/class="metric-card metric-card--tile/g) ?? []).length;
      nodeAssert.equal(n, keep.length, `Reichweite: ${keep.length} Kacheln (${size})`);
      const cols = Number(/class="metric-tiles"[^>]*style="--metric-cols: (\d+)"/.exec(html)?.[1]);
      const expected = Math.min(n, Number(size[0]) >= 2 ? 4 : 2);
      nodeAssert.equal(cols, expected, `${size}, ${n} Kacheln: das Stylesheet bekommt die Spaltenzahl des Modells`);
      const rows = Math.ceil(n / cols);
      const span = Number(/class="metric-tiles"[^>]*data-span-rows="(\d+)"/.exec(html)?.[1]);
      nodeAssert.equal(span, Math.ceil((rows * 119 + (rows - 1) * 20) / widgets.TILE_GEOMETRY.unit),
        `${size}, ${n} Kacheln: die Hoehe sind genau ${rows} Kachelreihen`);
      if (rows === 1) nodeAssert.equal(span, card);
      // Ab 768px stehen so viele Spalten, wie das Modell rechnet - nicht so viele, wie die Breite hergibt.
      const row = elementOf(overviewMarkup(html), '.metric-tiles');
      for (const width of [768, 1330, 1440]) {
        nodeAssert.equal(DASH.value(row, 'grid-template-columns', { env: { viewport: width } }), `repeat(${cols}, minmax(0, 1fr))`,
          `${width}px, ${size}, ${n} Kacheln: das Stylesheet stellt ${cols} Spalten`);
      }
      // Unter 768px rechnet niemand Spuren: dort bleibt die Spaltenzahl der Breite.
      nodeAssert.match(DASH.value(row, 'grid-template-columns', { env: { viewport: 390 } }) ?? '', /^repeat\(auto-(fit|fill), minmax\(160px, 1fr\)\)$/,
        `390px, ${size}: mobil bleibt die Spaltenzahl der Breite (Kacheln ab 160px)`);
      for (const part of ['.metric-card__label', '.metric-card__note']) {
        for (const el of select(overviewMarkup(html), `.metric-tiles ${part}`)) {
          for (const width of [768, 1440]) {
            const value = (/** @type {string} */ prop) => DASH.value(el, prop, { env: { viewport: width } });
            nodeAssert.ok(value('white-space') === 'nowrap' && value('text-overflow') === 'ellipsis' && value('overflow') === 'hidden',
              `${width}px: ${part} einzeilig mit Ellipse`);
          }
          nodeAssert.notEqual(DASH.value(el, 'white-space', { env: { viewport: 390 } }), 'nowrap', `390px: ${part} bricht um`);
        }
      }
    }
  }
  // Die Zahl passt weiter per fitMetricLeads - auch wenn sie nur ins Polster
  // der Kachel laeuft (gemessen "-196,14 €" 10px vor der Kante in 158px): die
  // Karte selbst laeuft dann nicht ueber, die Box der Zahl schon.
  const { fitMetricLeads } = await import('../public/utils/metric-card.ts');
  const savedObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  let callback = null;
  globalThis.ResizeObserver = class { constructor(cb) { callback = cb; } observe() {} unobserve() {} };
  try {
    const value = {
      attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; },
      closest: () => box, clientWidth: 124,
      get scrollWidth() { return [130, 118, 110][Number(this.attrs['data-fit'] ?? 0)]; },
    };
    const box = { isConnected: true, clientWidth: 156, scrollWidth: 156, querySelector: () => value };
    fitMetricLeads({ querySelectorAll: () => [value] });
    callback([{ target: box }]);
    nodeAssert.equal(value.attrs['data-fit'], '1', 'eine Zahl, die ins Polster laeuft, tritt eine Stufe zurueck');
  } finally {
    if (savedObserver) Object.defineProperty(globalThis, 'ResizeObserver', savedObserver); else delete globalThis.ResizeObserver;
  }
});

// --------------------------------------------------------
// Review p11 (B4): EINE ERWEITERUNGS-KACHEL WIRD NACH EINER GESTE NEU
// EINGEHAENGT. Ihr Koerper ist in jeder Groesse derselbe Platzhalter; der
// Markup-Vergleich in patchCustomize sah nie eine Aenderung, und die Kachel
// zeigte im Browser nach 1x1 -> 2x1 weiter "size=1x1" (zwei statt drei
// renderWidget-Aufrufe). Eine Kernkachel mit gleichem Markup bleibt stehen.
// --------------------------------------------------------
const beforeExtensionGesture = pendingTests.slice();
test('Review p11 (B4): eine Erweiterungs-Kachel wird nach Groesse oder Option neu eingehaengt, auch bei gleichem Platzhalter', async () => {
  await Promise.allSettled(beforeExtensionGesture);
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const placeholder = '<div class="widget extension-widget-mount" data-extension-widget-mount="1"></div>';
  nodeAssert.equal(__test.tileBodyChanged({ id: 'demo:hello', size: '2x1' }, placeholder, placeholder), true,
    'Erweiterung: gleicher Platzhalter, trotzdem neu - erst mountExtensionWidgets kennt Groesse und Optionen');
  nodeAssert.equal(__test.tileBodyChanged({ id: 'clock', size: '2x1' }, '<div>a</div>', '<div>a</div>'), false,
    'Kernkachel mit gleichem Markup: nichts neu zu zeichnen');
  nodeAssert.equal(__test.tileBodyChanged({ id: 'clock', size: '2x1' }, '<div>b</div>', '<div>a</div>'), true);
  // Der echte Aufrufer: eine Groessen-Geste zeichnet die Erweiterungs-Kachel
  // neu, haengt sie ueber wireFreshTiles ein, und ihr Modul zeichnet in der
  // neuen Groesse. Die Uhr daneben bleibt stehen.
  const { setExtensionModules, getExtensionModules } = await import('../public/utils/extension-widgets.ts');
  const modulesBefore = getExtensionModules();
  /** @type {string[]} */
  const drawnAs = [];
  const entry = `data:text/javascript,${encodeURIComponent('export function renderWidget(mount, opts) { globalThis.__extensionDrawn?.(opts); }')}`;
  setExtensionModules([{ id: 'demo', enabled: true, status: 'enabled', capabilities: { widgets: [{ id: 'demo:hello', entry, label: 'Hallo' }] } }]);
  /** @type {string[]} */
  const log = [];
  try {
    await withStage({ ...OVERVIEW_STAGE, globals: { __extensionDrawn: (/** @type {{ size: string }} */ opts) => drawnAs.push(opts.size) } }, async () => {
      const drawn = /** @type {WidgetConfig[]} */ ([{ id: 'demo:hello', visible: true, order: 0, size: '1x1' }, { id: 'clock', visible: true, order: 1, size: '1x1' }]);
      const { ses, grid, abort } = await gestureSession(drawn, { widgetConfig: drawn }, log);
      /** @type {any} */ (globalThis).getComputedStyle = gestureStyle(grid);
      ses.widgetConfig = drawn.map((w) => (w.id === 'demo:hello' ? { ...w, size: '2x1' } : w));
      ses.patchCustomize();
      for (let i = 0; i < 20 && !drawnAs.length; i += 1) await new Promise((resolve) => setImmediate(resolve));
      nodeAssert.deepEqual(log.filter((e) => e.startsWith('fresh') || e === 'rebuild'), ['fresh demo:hello'], 'die Erweiterung wird neu eingehaengt, die Uhr bleibt stehen, kein Neuaufbau');
      nodeAssert.deepEqual(drawnAs, ['2x1'], 'das Modul der Erweiterung zeichnet in der neuen Groesse');
      abort();
    });
  } finally {
    setExtensionModules(modulesBefore);
  }
});

// --------------------------------------------------------
// Review p11 (B5): IM ANPASSEN-MODUS STARTET DIE FASTEN-KACHEL NICHTS. Der
// Knopf schrieb weiter, der stille Abgleich schweigt dort: im Browser fastete
// der Server, die Kachel bot weiter "Fasten starten" an, auch nach
// "Abbrechen". Wie jeder Kachelinhalt im Anpassen-Modus (wireLinks) steht er
// dort still - gesperrt, ohne Handler; ausserhalb bleibt er verdrahtet.
// --------------------------------------------------------
const beforeFastingModes = pendingTests.slice();
test('Review p11 (B5): der Fasten-Knopf ist im Anpassen-Modus gesperrt und schreibt nichts', async () => {
  await Promise.allSettled(beforeFastingModes);
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const make = () => {
    const listeners = [];
    const button = { disabled: false, addEventListener: (type, fn) => listeners.push([type, fn]) };
    const root = {
      isConnected: false,
      querySelector: (sel) => (sel === '[data-fasting-widget-action]' ? button : null),
      querySelectorAll: () => [],
    };
    return { button, listeners, container: { querySelector: (sel) => (sel === '.fasting-widget' ? root : null) } };
  };
  // Ohne `refresh`: die Uhr haengt sich dann nicht an das Dokument (Attrappe).
  const signal = new AbortController().signal;
  const editing = make();
  const disposeEditing = __test.wireFastingWidget(editing.container, null, { active: null }, signal, { editing: true });
  nodeAssert.equal(editing.button.disabled, true, 'Anpassen: der Knopf ist gesperrt');
  nodeAssert.equal(editing.listeners.length, 0, 'Anpassen: kein Handler, der schreiben koennte');
  const normal = make();
  const disposeNormal = __test.wireFastingWidget(normal.container, null, { active: null }, signal);
  nodeAssert.equal(normal.button.disabled, false);
  nodeAssert.deepEqual(normal.listeners.map(([type]) => type), ['click'], 'ausserhalb startet der Knopf');
  disposeEditing?.();
  disposeNormal?.();
  // Beide Aufrufer reichen den Modus durch: der Aufbau und die neu gezeichnete
  // Kachel nach einer Geste im Anpassen-Modus (wireFreshTiles).
  await withStage(OVERVIEW_STAGE, async () => {
    /** @param {boolean} isCustomizing */
    const session = async (isCustomizing) => {
      const tile = make();
      const run = await overviewSession({ steps: ['draw', 'grid', 'customize'], isCustomizing, data: { fasting: { active: null } } });
      const find = run.container.querySelector;
      run.container.querySelector = (/** @type {string} */ sel) => (sel === '.fasting-widget' ? tile.container.querySelector(sel) : find(sel));
      run.ses.wireDashboardEditMode = () => {};
      return { ...run, tile };
    };
    for (const isCustomizing of [true, false]) {
      const built = await session(isCustomizing);
      built.ses.rebuildDashboard([]);
      nodeAssert.equal(built.tile.button.disabled, isCustomizing, `Aufbau (${isCustomizing ? 'Anpassen' : 'normal'}): gesperrt nur im Anpassen-Modus`);
      nodeAssert.equal(built.tile.listeners.length, isCustomizing ? 0 : 1, `Aufbau (${isCustomizing ? 'Anpassen' : 'normal'}): ein Handler nur ausserhalb`);
      built.ses.disposeFastingClock?.();
      built.abort();
    }
    const gesture = await session(true);
    gesture.ses.wireFreshTiles(gesture.shell, [element({ dataset: { widgetId: 'fasting' } })]);
    nodeAssert.equal(gesture.tile.button.disabled, true, 'neu gezeichnete Kachel im Anpassen-Modus: gesperrt');
    nodeAssert.equal(gesture.tile.listeners.length, 0, 'und ohne Handler');
    gesture.ses.disposeFastingClock?.();
    gesture.abort();
  });
});

// --------------------------------------------------------
// Review p11 (B6): DAS DREHEN SIEHT DEN BUEHNENWECHSEL AUCH OHNE HEUTE-BLATT.
// createPhoneProgramFit las die gezeichnete Buehne nur am Blatt; ist es
// abgewaehlt, blieben die am Telefon gezeichneten Kacheln nach 390 -> 800px
// ohne Spannen (gemessen Notizen 1x2 546 statt 612px, Listen kurz).
// --------------------------------------------------------
test('Review p11 (B6): das Raster nennt seine Buehne, und ein Wechsel baut neu - auch ohne Heute-Blatt', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const run = (tileStage) => {
    const listeners = {};
    const frames = [];
    const grid = { dataset: { tileStage } };
    const win = {
      addEventListener: (type, fn) => { listeners[type] = fn; },
      requestAnimationFrame: (fn) => { frames.push(fn); return frames.length; },
      cancelAnimationFrame: () => {},
      document: { querySelector: (sel) => (sel === '#dashboard-widget-grid' ? grid : null) },
    };
    const calls = [];
    __test.createPhoneProgramFit(/** @type {Window} */ (/** @type {unknown} */ (win)), new AbortController().signal, (crossed) => calls.push(crossed));
    listeners.resize();
    frames[0]();
    return calls;
  };
  // Ohne matchMedia ist hier die breite Buehne (onPhoneStage).
  nodeAssert.deepEqual(run('phone'), [true], 'am Telefon gezeichnet, jetzt breit: neu bauen');
  nodeAssert.deepEqual(run('wide'), [false], 'dieselbe Buehne: nur nachmessen');
  // Das Raster traegt die Buehne, fuer die es gezeichnet ist.
  const html = markupOf(__test.renderDashboardLayout([{ id: 'clock', visible: true, order: 0, size: '1x1' }], {}, null, 'EUR'));
  nodeAssert.match(html, /id="dashboard-widget-grid"[^>]*data-tile-stage="wide"/);
});

// --------------------------------------------------------
// Review p11: KATEGORIEN TRAGEN HOEHE NUR, WO SIE STEHEN. dashboard.css blendet
// `.note-item__categories` in jeder einspaltigen und jeder einzeiligen Groesse
// aus; die Hoehenrechnung der Notizkachel zaehlte sie trotzdem mit - fuenf
// Notizen in 1x2 sprangen von 145 auf 177 Spuren, nur weil sie Kategorien
// trugen (~128px leer unter der letzten Karte).
// --------------------------------------------------------
test('Review p11: die Notizkachel rechnet Kategorien nur in den Groessen ein, in denen dashboard.css sie zeigt', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const css = readFileSync(new URL('../public/styles/dashboard.css', import.meta.url), 'utf8');
  const hidden = new Set();
  for (const rule of eachRule(css)) {
    if (rule.at.length || !/display:\s*none/.test(rule.body)) continue;
    for (const selector of rule.selector.split(',')) {
      const size = /^\.widget-size--(\d+x\d+) \.note-item__categories$/.exec(selector.trim())?.[1];
      if (size) hidden.add(size);
    }
  }
  nodeAssert.ok(hidden.has('1x2') && hidden.has('2x1') && !hidden.has('2x2'), `Reichweite: die Regel steht (${[...hidden]})`);
  const notes = (categories) => Array.from({ length: 5 }, (_, i) => ({
    id: i + 1, title: `N${i}`, content: 'x', categories: categories ? [{ id: 1, name: 'Haus', scope: 'family' }] : [],
  }));
  for (let cols = 1; cols <= 4; cols += 1) {
    for (let rows = 1; rows <= 4; rows += 1) {
      const size = `${cols}x${rows}`;
      const plain = __test.tileSpanOf(__test.renderPinnedNotes(notes(false), size, 5));
      const tagged = __test.tileSpanOf(__test.renderPinnedNotes(notes(true), size, 5));
      if (hidden.has(size)) {
        // `sizes` nennt auch die anderen Groessen (2x2 zeigt Kategorien) - verglichen
        // wird die Spanne dieser Groesse und ihre Fuellstufen.
        nodeAssert.deepEqual([tagged.rows, tagged.steps], [plain.rows, plain.steps], `${size}: Kategorien stehen nicht, also keine Hoehe dafuer`);
      } else {
        nodeAssert.ok(tagged.rows > plain.rows, `${size}: Kategorien stehen und brauchen ihre Zeile (${tagged.rows} / ${plain.rows})`);
      }
    }
  }
});

// --------------------------------------------------------
// Review p11: SCHEITERT EIN ANLEGEN-BLATT, NACHDEM DIE UEBERSICHT GEGANGEN IST,
// bleibt man, wo man jetzt steht. Der Ausweichweg ins Modul (openNewTarget)
// riss einen sonst von der neuen Seite weg. Dass das Blatt selbst nicht mehr
// aufgeht, haelt test:dashboard-a11y "DW p11".
// --------------------------------------------------------
const beforeNewSheetAbort = pendingTests.slice();
test('Review p11: ein Anlegen-Blatt, das erst nach dem Verlassen der Uebersicht scheitert, wechselt nicht ins Modul', async () => {
  await Promise.allSettled(beforeNewSheetAbort);
  const names = ['window', 'document', '__openNewSheet'];
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const visited = [];
  const set = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  set('window', { ...(globalThis.window ?? {}), yuvomi: { navigate: async (route) => { visited.push(route); } } });
  set('document', { getElementById: () => null });
  let page = null;
  set('__openNewSheet', async () => {
    page?.abort();
    throw new Error('offline');
  });
  const origError = console.error;
  console.error = () => {};
  try {
    const { __test: dash } = await import('../public/pages/dashboard/index.ts');
    // Gegenprobe: steht die Uebersicht noch, nimmt das Anlegen den Weg ins Modul.
    page = null;
    await dash.openNewTarget('/notes', { signal: new AbortController().signal });
    nodeAssert.deepEqual(visited, ['/notes'], 'das Blatt laedt nicht - der Weg ins Modul');
    visited.length = 0;
    page = new AbortController();
    await dash.openNewTarget('/notes', { signal: page.signal });
    nodeAssert.deepEqual(visited, [], 'die Uebersicht ist schon gegangen - kein Sprung ins Modul');
  } finally {
    console.error = origError;
    for (const name of names) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete globalThis[name];
    }
  }
});

// --------------------------------------------------------
// Review p11 (B7): IN TELEFON-ANPASSEN-MODUS NIMMT patchCustomize DIE MERGED CFG.
// Ohne die Korrektur sah tileDrawKey bei jeder Geste eine Aenderung, weil
// patchCustomize die bare phone-cfg las, der Aufbau aber die merged cfg.
// Der Pruefer bat um einen Test, der eine Geste im Telefon-Modus ausfuehrt.
// --------------------------------------------------------
/* Im Telefon-Anpassen-Modus liest eine Geste dieselbe Anordnung wie der
 * Aufbau: Telefon-Sichtbarkeit und -Reihenfolge, Groessen und Optionen vom
 * Desktop (mergePhoneDisplayCfg). Las sie die blanke Telefon-Anordnung, sah
 * tileDrawKey bei jeder Geste eine Aenderung und zeichnete jede Kachel neu
 * (#1115 Blocker); und eine neu eingeblendete Kachel zeigt dort keine
 * Groessen-Auswahl. Der Pruefer bat um einen Test, der eine Geste im
 * Telefon-Modus ausfuehrt. */
const beforePhoneGesture = pendingTests.slice();
test('Review p11 (B7): patchCustomize leitet phoneCustomize ab und baut cfg aus mergePhoneDisplayCfg', async () => {
  await Promise.allSettled(beforePhoneGesture);
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const desktop = /** @type {WidgetConfig[]} */ ([
    { id: 'tasks', visible: true, order: 0, size: '2x2', options: { limit: 4 } },
    { id: 'calendar', visible: true, order: 1, size: '1x1' },
  ]);
  const phoneBefore = /** @type {WidgetConfig[]} */ ([{ id: 'tasks', visible: false, order: 0 }, { id: 'calendar', visible: true, order: 1 }]);
  const drawn = __test.mergePhoneDisplayCfg(desktop, phoneBefore).filter((w) => w.visible);
  /** @type {string[]} */
  const log = [];
  await withStage(OVERVIEW_STAGE, async () => {
    const { ses, grid, abort } = await gestureSession(drawn, { desktopWidgetConfig: desktop, widgetConfig: phoneBefore }, log);
    /** @type {any} */ (globalThis).getComputedStyle = gestureStyle(grid);
    // Die Geste: Aufgaben einblenden, in der Telefon-Anordnung.
    ses.widgetConfig = phoneBefore.map((w) => ({ ...w, visible: true }));
    ses.patchCustomize();
    nodeAssert.deepEqual(log.filter((e) => e.startsWith('fresh') || e === 'rebuild'), ['fresh tasks'],
      'nur die eingeblendete Kachel ist neu - der Kalender bleibt stehen, ohne Neuaufbau');
    const tasks = grid.children.find((/** @type {any} */ el) => el.dataset.widgetId === 'tasks');
    nodeAssert.ok(tasks, 'Reichweite: die Aufgaben stehen im Raster');
    nodeAssert.ok(tasks.classList.contains('widget-size--2x2'), 'mit der Groesse vom Desktop');
    nodeAssert.doesNotMatch(tasks.outerHTML, /widget-edit-controls__size/, 'und ohne Groessen-Auswahl (Telefon-Anpassen)');
    abort();
  });

  // Der Aufbau im Telefon-Modus: renderDashboardLayout mit phoneCustomize: true erzeugt
  // keine Groessen-Selektor-Buttons (sie sind im Telefon-Anpassen-Modus verborgen).
  const cfg = [
    { id: 'tasks', visible: true, order: 0, size: '2x2' },
    { id: 'calendar', visible: true, order: 1, size: '1x1' },
  ];
  const desktopHtml = markupOf(__test.renderDashboardLayout(cfg, {}, null, 'EUR', { editing: true, phoneCustomize: false }));
  const phoneHtml   = markupOf(__test.renderDashboardLayout(cfg, {}, null, 'EUR', { editing: true, phoneCustomize: true }));

  nodeAssert.match(desktopHtml, /widget-edit-controls__size/,
    'Desktop-Anpassen: Groessen-Selektor muss sichtbar sein');
  nodeAssert.doesNotMatch(phoneHtml, /widget-edit-controls__size/,
    'Telefon-Anpassen: Groessen-Selektor darf nicht erscheinen (phoneCustomize)');

  // Die merged cfg entspricht dem, was patchCustomize berechnen wuerde:
  // desktop-Groessen werden beibehalten, Sichtbarkeit kommt aus der phone-cfg.
  const phoneCfg = /** @type {WidgetConfig[]} */ ([
    { id: 'tasks', visible: false, order: 0 },
    { id: 'calendar', visible: true, order: 1 },
  ]);
  const merged = __test.mergePhoneDisplayCfg(cfg, phoneCfg);
  nodeAssert.equal(merged.find((w) => w.id === 'tasks')?.visible, false, 'merged cfg: tasks-Sichtbarkeit aus phone-cfg');
  nodeAssert.equal(merged.find((w) => w.id === 'tasks')?.size, '2x2', 'merged cfg: tasks-Groesse aus desktop-cfg');
  nodeAssert.equal(merged.find((w) => w.id === 'calendar')?.visible, true, 'merged cfg: calendar-Sichtbarkeit aus phone-cfg');
});

// --------------------------------------------------------
// Kalendertag der Route: der des Haushalts, nie der UTC-Tag
// --------------------------------------------------------
/* Die Dashboard-Route vergleicht Werte, die der Nutzer als Kalendertag
 * eingegeben hat (Mahlzeitendatum, Faelligkeit, Budget-Monat), mit "heute".
 * Bis 2026-08-18 zog sie dieses "heute" zum Teil aus `toISOString()`, also
 * den UTC-Tag: oestlich von UTC lieferte das Dashboard in den fruehen
 * Morgenstunden die Mahlzeiten des VORTAGS, westlich davon am spaeten Abend
 * die von morgen, und am Monatsersten den falschen Budget-Monat. Die CI laeuft
 * in UTC, wo beide Tage immer gleich sind - der Fehler war dort unsichtbar.
 *
 * Hier stehen Uhr und Haushaltszone deshalb fest, auf beiden Seiten der
 * Datumsgrenze: 01:30 in Berlin ist schon der 1. April (UTC noch der 31.
 * Maerz), 20:00 in Los Angeles noch der 31. Maerz (UTC schon der 1. April).
 * Der Fall faelscht `Date` und die Zone der geteilten Datenbank und laeuft
 * darum nach allen anderen. */
const beforeRouteDay = pendingTests.slice();
test('die Route nimmt Tag und Monat der Haushaltszone, nicht den UTC-Tag', async () => {
  await Promise.allSettled(beforeRouteDay);
  const { get } = await import('../server/db.js');
  const { createCalendarApp } = await import('./calendar-app.js');
  const routeDb = get();
  const zoneBefore = routeDb.prepare("SELECT value FROM sync_config WHERE key = 'household_timezone'").get();
  const setZone = (/** @type {string} */ zone) => routeDb.prepare(`
    INSERT INTO sync_config (key, value) VALUES ('household_timezone', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(zone);
  const userId = Number(routeDb.prepare(`INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES ('dashboard-day-admin', 'Tag', 'x', '#007AFF', 'admin')`).run().lastInsertRowid);
  for (const [date, title] of [['2026-03-31', 'Mahlzeit 31. Maerz'], ['2026-04-01', 'Mahlzeit 1. April']]) {
    routeDb.prepare("INSERT INTO meals (date, meal_type, title, created_by) VALUES (?, 'dinner', ?, ?)").run(date, title, userId);
  }
  const app = await createCalendarApp({
    mount: ['dashboard'],
    auth: (/** @type {any} */ req, /** @type {any} */ _res, /** @type {() => void} */ next) => {
      req.authUserId = userId;
      req.authRole = 'admin';
      req.session = { userId, role: 'admin' };
      next();
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    for (const { zone, at, day, month } of [
      { zone: 'Europe/Berlin', at: '2026-03-31T23:30:00Z', day: '1. April', month: '2026-04' },
      { zone: 'America/Los_Angeles', at: '2026-04-01T03:00:00Z', day: '31. Maerz', month: '2026-03' },
    ]) {
      setZone(zone);
      mock.timers.setTime(new Date(at).getTime());
      try {
        const body = await (await fetch(`http://127.0.0.1:${server.address().port}/api/v1/dashboard/`)).json();
        const meals = (body.todayMeals ?? []).map((/** @type {{ title: string }} */ m) => m.title).filter((/** @type {string} */ t) => t.startsWith('Mahlzeit '));
        nodeAssert.deepEqual(meals, [`Mahlzeit ${day}`], `${zone}, ${at}: heute ist der ${day} des Haushalts`);
        nodeAssert.equal(body.budget?.month, month, `${zone}, ${at}: der Budget-Monat ist der des Haushalts`);
      } finally {
        mock.timers.setTime(SUITE_NOW);
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    routeDb.prepare('DELETE FROM meals WHERE created_by = ?').run(userId);
    routeDb.prepare('DELETE FROM users WHERE id = ?').run(userId);
    if (zoneBefore) setZone(zoneBefore.value);
    else routeDb.prepare("DELETE FROM sync_config WHERE key = 'household_timezone'").run();
  }
});

test('2c: draw() setzt eine Vorlage an jede der fuenf Stellen, wie insertAdjacentHTML den String', async () => {
  const { draw } = await import('../public/utils/lit-draw.ts');
  const { html } = await import('lit-html');
  const cases = /** @type {const} */ ([
    ['replace', '<i></i><b>neu</b>'],
    ['beforebegin', '<b>neu</b><p><i></i></p>'],
    ['afterbegin', '<p><b>neu</b><i></i></p>'],
    ['beforeend', '<p><i></i><b>neu</b></p>'],
    ['afterend', '<p><i></i></p><b>neu</b>'],
  ]);
  for (const [position, expected] of cases) {
    const holder = litDocument.createElement('div');
    holder.insertAdjacentHTML('afterbegin', '<p><i></i></p>');
    const target = /** @type {Element} */ (/** @type {unknown} */ (holder.firstElementChild));
    draw(target, html`<b>${'neu'}</b>`, position);
    const drawn = position === 'replace' ? nodesMarkup([...target.childNodes]) : nodesMarkup([...holder.childNodes]);
    nodeAssert.equal(drawn, position === 'replace' ? '<b>neu</b>' : expected, `draw(…, '${position}')`);
  }
});

test('2c: sameMarkup() vergleicht wie vorher die Strings - gleiche Stelle, gleiche Werte', async () => {
  const { foreign, sameMarkup } = await import('../public/utils/lit-draw.ts');
  const { html } = await import('lit-html');
  const tile = (/** @type {unknown} */ v) => html`<b>${v}</b>`;
  const other = (/** @type {unknown} */ v) => html`<i>${v}</i>`;
  nodeAssert.ok(sameMarkup(tile('a'), tile('a')), 'dieselbe Vorlage, dieselben Werte');
  nodeAssert.ok(!sameMarkup(tile('a'), tile('b')), 'andere Werte zeichnen anders');
  nodeAssert.ok(!sameMarkup(tile('a'), other('a')), 'andere Vorlage zeichnet anders');
  nodeAssert.ok(sameMarkup([tile('a'), tile(foreign('<s></s>'))], [tile('a'), tile(foreign('<s></s>'))]), 'Listen und fremdes Markup elementweise');
  nodeAssert.ok(!sameMarkup(tile(foreign('<s></s>')), tile(foreign('<u></u>'))), 'anderes fremdes Markup');
  nodeAssert.ok(!sameMarkup([tile('a')], [tile('a'), tile('a')]), 'andere Laenge');
  nodeAssert.ok(sameMarkup('<p></p>', '<p></p>') && !sameMarkup('<p></p>', tile('p')), 'Strings wie bisher');
});

test('2c: fieldDefault() setzt das value-ATTRIBUT eines Feldes wie vorher der Markup-String', async () => {
  // `value=${x}` auf einem <input> verbietet LIT-BINDING (lit setzt dort spaeter
  // die Eigenschaft nicht nach). Der Optionen-Dialog braucht aber nur den
  // Vorgabewert eines frisch gezeichneten Feldes: das Attribut, maskiert wie
  // jedes Attribut, und `form.reset()` kehrt dorthin zurueck.
  const { fieldDefault } = await import('../public/utils/lit-draw.ts');
  const { html } = await import('lit-html');
  nodeAssert.equal(markupOf(html`<input type="number" ${fieldDefault('5')}>`), '<input type="number" value="5">');
  nodeAssert.equal(markupOf(html`<input type="text" ${fieldDefault('a"&<b')}>`), '<input type="text" value="a&quot;&amp;<b">',
    'als Attribut maskiert, nicht als Markup gelesen');
  nodeAssert.throws(() => markupOf(html`<p>${fieldDefault('5')}</p>`), /belongs on an element/, 'nur an einem Element');
});

test('2c: lazyImage() setzt src nur fuer eine data:image/...-URL, sonst gar keins (#3164)', async () => {
  // avatar_data/photo_data/icon_data sollen immer data:image/... sein - aber
  // das ist eine Annahme ueber den Server, keine Garantie im Browser. Ohne
  // dieses Gatter liefe eine externe URL (Tracking-Pixel) oder `javascript:`
  // unverpackt in src, so wie frueher der Markup-String es tat.
  const { lazyImage } = await import('../public/utils/lit-draw.ts');
  const { html } = await import('lit-html');
  nodeAssert.equal(markupOf(html`${lazyImage('data:image/png;base64,AAAA')}`), '<img src="data:image/png;base64,AAAA" alt loading="lazy">');
  nodeAssert.equal(markupOf(html`${lazyImage('DATA:IMAGE/PNG;base64,AAAA')}`), '<img src="DATA:IMAGE/PNG;base64,AAAA" alt loading="lazy">',
    'das Schema ist case-insensitiv, wie der Browser es liest');
  for (const url of ['https://evil.example/pixel.png', 'javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', '']) {
    nodeAssert.equal(markupOf(html`${lazyImage(url)}`), '<img alt loading="lazy">', JSON.stringify(url));
  }
});

/* 2c: EINE UNVERAENDERTE KACHEL WIRD NICHT NEU GEZEICHNET. Die Seite vergleicht
 * zwei Renderings mit `sameMarkup` (markup.ts) - wie vorher zwei Strings. Das
 * haelt nur, solange jede Vorlage nur Primitive, Vorlagen, Listen, `nothing`
 * und Direktiven mit primitiven Argumenten traegt: ein frisches Objekt je
 * Aufruf meldete jede Kachel als geaendert. Jede Kachel mit Zeilen, nicht nur
 * im Leerzustand. */
test('2c: jede Kachel zeichnet bei gleichen Daten dieselbe Vorlage (sameMarkup), bei anderen nicht', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const { sameMarkup } = await import('../public/utils/lit-draw.ts');
  const { setPermissions, clearPermissions } = await import('../public/permissions.ts');
  const { nowFields } = await import('../public/shared/timezone.ts');
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { yuvomi: { isModuleDisabled: () => false } } });
  setPermissions({ admin: true, modules: {}, widgets: {}, capabilities: {} });
  // DIE UHR STEHT (#3263): die Uhrkachel liest `new Date()`. Zwei Aufrufe ueber
  // einen Minutenwechsel zeichneten zwei Zeiten, und der Fall flackerte. Die
  // feste Uhr steht eine Zehntelsekunde vor dem Wechsel - dort, wo eine
  // laufende Uhr ihn reisst.
  const fixedDate = new Date('2026-12-13T09:41:59.900Z');
  try {
    /** @type {<T>(n: number, f: (i: number) => T) => T[]} */
    const items = (n, f) => Array.from({ length: n }, (_, i) => f(i));
    const soon = (/** @type {number} */ h) => new Date(Date.now() + h * 3600e3).toISOString();
    const users = items(3, (i) => ({ id: i + 1, display_name: `U${i}`, avatar_color: '#336699', avatar_data: i === 0 ? 'data:image/png;base64,AAAA' : null }));
    const makeData = (title = 'T') => ({
      users,
      urgentTasks: items(4, (i) => ({ id: i + 1, title: `${title}${i}`, priority: i ? 'high' : 'none', status: i === 2 ? 'in_progress' : 'open', due_date: null, assigned_users: [{ id: 1, display_name: 'U0', color: '#336699' }] })), openTaskCount: 9,
      upcomingEvents: items(4, (i) => ({ id: i + 1, title: `E${i}`, start_datetime: soon(i + 2), end_datetime: soon(i + 3), location: 'Ort', assigned_users: [] })),
      weekEvents: items(2, (i) => ({ id: i + 1, title: `W${i}`, start_datetime: soon(i + 2), color: '#112233' })),
      birthdays: items(4, (i) => ({ id: i + 1, name: `B${i}`, days_until: i + 1, next_birthday: '2027-01-01', next_age: 30, family_user_color: i ? null : '#336699', photo_data: i === 1 ? 'data:image/png;base64,AAAA' : null })), birthdayTotal: 6,
      countdowns: items(3, (i) => ({ id: i + 1, source: (/** @type {const} */ (['event', 'task', 'document']))[i], title: `C${i}`, date: '2027-01-01', days_until: 10 + i, person_name: i ? 'Anna' : null })), countdownTotal: 5,
      budget: { entryCount: 4, income: 3000, expenses: 1200, balance: 1800, topExpenses: items(4, (i) => ({ category: `c${i}`, amount: 100 - i })) },
      rewards: { view: 'approver', me: 1, standings: items(3, (i) => ({ id: 20 + i, display_name: `K${i}`, balance: i ? 5 : -2 })), catalog: [{ name: 'Kino', cost: 10, is_active: 1 }], pending: 1 },
      health: { hasMeds: true, dosesTotal: 3, dosesTaken: 1, lowStockCount: 1, nextDose: { time: '20:00', name: 'D3' } },
      cycle: { periods: [{ start_date: '2026-08-29', end_date: '2026-09-02' }], settings: {} },
      fasting: { settings: { clock_mode: 'auto', zone_mode: 'timer' }, active: null, lastCompleted: null },
      nutrition: { target: { energy: 2000, protein: 80 }, totals: { energy: 900, protein: 30 }, entryCount: 3 },
      housekeeping: { configured: true, present: true, workerName: 'Maria', presentSince: soon(-1), unpaidAmount: 40, visitsThisMonth: 3 },
      schedule: { hasTypes: true, entries: items(3, (i) => ({ user_id: i + 1, shift_type: i ? { name: 'Frueh', color: '#ff0000', icon: 'sun' } : null, source: i === 2 ? 'extra' : undefined })).concat(/** @type {any} */ ({ user_id: 1, source: 'plan', plan: { category: 'school' }, shift_type: { name: 'Mathe', start_time: '08:00', end_time: '08:45' } })) },
      waste: { items: items(4, (i) => ({ type: { id: i + 1, name: `W${i}`, sort_order: i, color: '#00ff00', icon: 'trash' }, next: i ? { date_key: `2027-01-0${i}`, moved: i === 1, coalesced: i === 2, origins: [{ kind: 'schedule', original_date: '2026-12-31' }], deep_link: `?type=${i + 1}` } : null })), needsRefresh: true },
      pantryExpiring: { items: items(4, (i) => ({ name: `P${i}`, quantity: 1, unit: 'pcs', days_left: i - 1, location_name: 'fridge' })), total: 6 },
      todayMeals: [{ meal_type: 'lunch', recipe_id: 3, title: 'Suppe', recipe_has_image: true, cook_user_id: 1, cook_name: 'U0' }],
      pinnedNotes: items(4, (i) => ({ id: i + 1, title: `N${i}`, content: 'x', color: i ? '#FFEB3B' : null, categories: [{ name: 'Haus' }] })), notesTotal: 6,
      shoppingLists: [{ id: 1, name: 'Markt', open_count: 9, total_count: 12, items: items(3, (i) => ({ name: `A${i}`, quantity: i ? '2' : null })) }], shoppingOpenCount: 9, shoppingOpenLists: 2,
      quicklinks: [{ name: 'Jellyfin', url: 'https://media.example', icon_data: 'data:image/png;base64,AAAA' }, { name: 'NAS', url: 'http://nas.local', icon_name: 'server', color: '#123456', visibility: 'private' }, { name: 'Wiki', url: 'https://wiki.example' }],
      memberTodayTasks: [{ user_id: 1, open_count: 2 }], tasksDoneToday: 1, familyStatuses: [{ user_id: 2, state: 'away', note: 'Arzt' }],
    });
    const data = makeData();
    const ids = Object.keys(__test.dashboardTileRenderers([], /** @type {any} */ (data), null, 'EUR'));
    // Die Kennzahlreihe zeigt nur, was keine eigene Kachel hat: sie bekommt ihr eigenes Raster.
    const cfgFor = (/** @type {string} */ id) => (id === 'metrics' ? [{ id, visible: true, order: 0, size: '2x1' }] : ids.map((w, i) => ({ id: w, visible: true, order: i, size: '1x1' })));
    /** @type {string[]} */
    const filled = [];
    for (const id of ids) {
      const r = __test.dashboardTileRenderers(/** @type {WidgetConfig[]} */ (cfgFor(id)), /** @type {any} */ (data), null, 'EUR', { now: fixedDate })[id];
      for (const size of ['1x1', '1x2', '2x1']) {
        nodeAssert.ok(sameMarkup(r(size, {}), r(size, {})), `${id} ${size}: zwei Aufrufe, dieselbe Vorlage`);
      }
      const drawn = markupOf(r('1x2', {}));
      if (drawn && !/widget__empty/.test(drawn)) filled.push(id);
    }
    // Reichweite: jede Kachel mit Daten zeigt Inhalt, nicht den Leerzustand.
    nodeAssert.deepEqual(ids.filter((id) => !filled.includes(id) && id !== 'weather'), [], 'jede Kachel zeichnet Zeilen');
    // Und der Vergleich schweigt nicht: andere Daten, andere Vorlage.
    const other = makeData('X');
    const cfg = /** @type {WidgetConfig[]} */ (cfgFor('tasks'));
    nodeAssert.ok(!sameMarkup(__test.dashboardTileRenderers(cfg, /** @type {any} */ (data), null, 'EUR').tasks('1x2', {}),
      __test.dashboardTileRenderers(cfg, /** @type {any} */ (other), null, 'EUR').tasks('1x2', {})), 'ein anderer Aufgabentitel zeichnet anders');
    nodeAssert.ok(!sameMarkup(__test.dashboardTileRenderers(cfg, /** @type {any} */ (data), null, 'EUR').tasks('1x1', {}),
      __test.dashboardTileRenderers(cfg, /** @type {any} */ (data), null, 'EUR').tasks('1x2', {})), 'eine andere Groesse zeichnet anders');
    // Und die Uhrkachel las wirklich die feste Uhr, nicht die Wanduhr.
    const f = nowFields(fixedDate);
    const hhmm = `${String(f.hour).padStart(2, '0')}:${String(f.minute).padStart(2, '0')}`;
    nodeAssert.match(markupOf(__test.dashboardTileRenderers(/** @type {WidgetConfig[]} */ (cfgFor('clock')), /** @type {any} */ (data), null, 'EUR', { now: fixedDate }).clock('1x1', {})),
      new RegExp(`datetime="${hhmm}"`), 'die Uhrkachel zeigt die feste Uhr');
  } finally {
    clearPermissions();
    if (savedWindow) Object.defineProperty(globalThis, 'window', savedWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('#2063: the budget tile names the days it sums when the month is not the calendar month', async () => {
  const { __test } = /** @type {any} */ (await import('../public/pages/dashboard/index.ts'));
  const data = { entryCount: 1, income: 10, expenses: 5, balance: 5 };
  const range = markupOf(__test.renderBudgetWidget({ ...data, period: { from: '2026-10-27', to: '2026-11-26' } }, 'EUR', '1x1'));
  nodeAssert.match(range, /dayRangeLabel.{1,30}2026-10-27.{1,20}2026-11-26/);
  const plain = markupOf(__test.renderBudgetWidget(data, 'EUR', '1x1'));
  nodeAssert.equal(plain.includes('2026-10-27'), false);
  nodeAssert.equal(plain.includes('monthlyBalance</span>'), true, 'the headline stands alone');
});

test('Schedule-Widget: eine ausgefallene Stunde steht durchgestrichen mit Wort da, ein Tag voller Ausfaelle sagt es', async () => {
  const { __test } = await import('../public/pages/dashboard/index.ts');
  const users = [{ id: 1, display_name: 'Mia' }];
  const lesson = (/** @type {string} */ name, more = {}) => ({
    user_id: 1, source: 'plan', plan_id: 4, plan: { name: 'Schule', category: 'school', kind: 'timetable' }, cancelled: false, change: null,
    lesson: { room: 'A1', teacher: null }, shift_type: { id: null, name, color: '#2563EB', start_time: '08:00', end_time: '08:45' }, ...more,
  });
  const tile = (/** @type {any[]} */ entries) => markupOf(__test.renderScheduleWidget({ hasTypes: true, entries }, users, '1x1'));
  const one = tile([lesson('Mathe'), lesson('Sport', { cancelled: true }), lesson('Deutsch', { change: { room: 'C3' }, original: { room: 'N2' }, lesson: { room: 'C3', teacher: null } })]);
  nodeAssert.match(one, /<s>(<!--[^>]*-->)?Sport(<!--[^>]*-->)?<\/s>/, 'durchgestrichen');
  nodeAssert.match(one, /schedule\.plans\.cancelled|fällt aus|cancelled/, 'und mit Wort, nicht nur als Stil');
  nodeAssert.match(one, /Deutsch: [^<]*C3/, 'die geaenderte Stunde mit dem neuen Raum');
  nodeAssert.match(one, /schedule-widget-row__name">Mia(<!--[^>]*-->)*<span class="schedule-widget-row__aside">/, 'auf der breiten Buehne neben dem Namen, in der Zeile selbst');
  const all = tile([lesson('Mathe', { cancelled: true }), lesson('Sport', { cancelled: true })]);
  nodeAssert.match(all, /schedule\.lesson\.allCancelled|Everything is cancelled|Alles fällt aus/, 'die Person bleibt auf der Kachel');
});

await Promise.all(pendingTests);

console.log(`\n[Dashboard-Test] Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen\n`);
if (failed > 0) process.exit(1);
