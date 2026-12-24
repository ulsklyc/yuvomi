/**
 * Test: Der Ersteller einer Aufgabe (#2451)
 * Zweck: Die Liste zeigt neben dem Titel, WER die Aufgabe angelegt hat, und
 *        ein Filter engt sie auf einen Ersteller ein. Festgenagelt ist:
 *        - GET /tasks, GET /tasks/:id und die Unteraufgaben tragen
 *          created_by_name, created_by_color und created_by_avatar
 *        - das Dashboard (urgentTasks) traegt sie NICHT: keine Uebersicht
 *          zeigt den Ersteller an
 *        - der Ersteller ist die Person, die POST geschickt hat, nicht die
 *          zugewiesene - die beiden zu verwechseln ist der ganze Grund, warum
 *          der Name auf der Karte ein Etikett braucht
 *        - ein geloeschtes Mitglied laesst keine namenlose Aufgabe zurueck:
 *          created_by ist NOT NULL, und ON DELETE CASCADE nimmt die Aufgabe mit
 *        - der Client-Filter trennt nach created_by, nicht nach dem Namen
 *        - die Einstellung "Ersteller in der Aufgabenliste anzeigen" steuert
 *          Karte, Filtergruppe und Detailzeile; ausgeschaltet setzt auch ein
 *          gemerktes Set keinen Ersteller-Filter, und ein vorher gesetzter
 *          engt die Liste nicht mehr ein; ein Ein-Personen-Haushalt zeigt den
 *          Ersteller nie
 *        Die Einstellung als Preference (admin-only, Boolean) halten
 *        test:settings-registry, test:admin-gates und test:preferences-answers.
 * Ausführen: npm run test:tasks-creator
 */
import assert from 'node:assert/strict';
import { markupOf } from './lit-markup.js';
import { litDocument } from './lit-document.mjs';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { register } from 'node:module';
import test from 'node:test';
// @ts-expect-error better-sqlite3-multiple-ciphers ships no type declarations (TS7016)
import Database from 'better-sqlite3-multiple-ciphers';
// @ts-expect-error express 5 ships no type declarations (TS7016)
import express from 'express';

register('./test-browser-loader.mjs', import.meta.url);
globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
// In-Memory-`localStorage`: die gemerkten Filter-Sets (tasks.js) liegen dort.
const store = new Map();
globalThis.localStorage = /** @type {Storage} */ (/** @type {unknown} */ ({
  getItem: (/** @type {string} */ k) => (store.has(k) ? store.get(k) : null),
  setItem: (/** @type {string} */ k, /** @type {unknown} */ v) => { store.set(k, String(v)); },
  removeItem: (/** @type {string} */ k) => { store.delete(k); },
  clear: () => store.clear(),
}));

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'tasks-creator-test-secret';

const { MIGRATIONS, get, _setTestDatabase } = await import('../server/db.js');
const { default: tasksRouter } = await import('../server/routes/tasks/index.ts');
const { default: dashboardRouter } = await import('../server/routes/dashboard.js');
const { resolvePermissions, buildSessionModuleAccess } = await import('../server/authorize/index.ts');
// `state` ist dort ein Objektliteral mit `[]`-Startwerten (Typ never[]): fuer
// die Proben hier zaehlt das Verhalten, nicht dieser Typ.
const { __test: tasksHooks, openTaskById } = await import('../public/pages/tasks/index.ts');
const tasksPage = /** @type {any} */ (tasksHooks);
// Das Filterblatt baut seine Gruppen mit lit-html (views/filters.ts, sheetMarkup):
// im Browser in `document`, hier im Dokument von lit-html.
globalThis.document ??= /** @type {any} */ (litDocument);

const moduleDatabase = get();
const db = buildMigratedDatabase(MIGRATIONS);
_setTestDatabase(db);
moduleDatabase.close();

/**
 * @param {any} database
 * @param {{ version: number, description: string, up: string | ((db: any) => void), afterUp?: (db: any) => void }} migration
 */
function applyMigration(database, migration) {
  if (typeof migration.up === 'function') migration.up(database);
  else database.exec(migration.up);
  if (typeof migration.afterUp === 'function') migration.afterUp(database);
  database.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)')
    .run(migration.version, migration.description);
}

/** @param {Array<Parameters<typeof applyMigration>[1]>} migrations */
function buildMigratedDatabase(migrations) {
  const database = new Database(':memory:');
  database.pragma('foreign_keys = ON');
  database.exec(`
    CREATE TABLE schema_migrations (
      version INTEGER PRIMARY KEY,
      description TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
    )
  `);
  for (const migration of migrations) applyMigration(database, migration);
  return database;
}

/**
 * @param {string} prefix
 * @param {string} [role]
 * @param {string} [color]
 * @returns {number}
 */
function seedUser(prefix, role = 'member', color = '#007AFF') {
  return db.prepare(`
    INSERT INTO users (username, display_name, password_hash, avatar_color, role)
    VALUES (?, ?, 'hash', ?, ?)
  `).run(`${prefix}-${randomUUID()}`, prefix, color, role).lastInsertRowid;
}

const ADMIN  = seedUser('admin', 'admin', '#FF3B30');
const MEMBER = seedUser('member', 'member', '#34C759');

let actor = { id: ADMIN, role: 'admin' };
const app = express();
app.use(express.json());
app.use((/** @type {any} */ req, /** @type {unknown} */ _res, /** @type {() => void} */ next) => {
  req.authUserId = actor.id;
  req.authRole = actor.role;
  req.session = { userId: actor.id, role: actor.role };
  req.sessionModuleAccess = buildSessionModuleAccess(resolvePermissions(db, { id: actor.id, role: actor.role }));
  next();
});
app.use('/api/v1/tasks', tasksRouter);
app.use('/api/v1/dashboard', dashboardRouter);
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/api/v1`;

test.after(() => { server.close(); db.close(); });

/** @typedef {{ id: number, role: string }} Actor */

/**
 * @param {string} method
 * @param {string} path
 * @param {{ as?: Actor, body?: unknown }} [options]
 * @returns {Promise<{ status: number, body: any }>}
 */
async function call(method, path, { as, body } = {}) {
  if (as) actor = as;
  const res = await fetch(`${origin}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const asAdmin  = { id: ADMIN,  role: 'admin' };
const asMember = { id: MEMBER, role: 'member' };

/** Die drei Felder, die der JOIN beilegt - sie gehoeren zusammen. */
const CREATOR_FIELDS = ['created_by_name', 'created_by_color', 'created_by_avatar'];

/**
 * @param {string} title
 * @param {{ as?: Actor } & Record<string, unknown>} [options]
 */
const createTask = async (title, { as = asAdmin, ...rest } = {}) => {
  const r = await call('POST', '/tasks', { as, body: { title, ...rest } });
  assert.equal(r.status, 201, `POST /tasks ${title}: ${JSON.stringify(r.body)}`);
  return r.body.data;
};

// --------------------------------------------------------

test('GET /tasks: jede Aufgabe traegt die drei Ersteller-Felder', async () => {
  const created = await createTask('von der Adminperson', { as: asAdmin });

  const list = await call('GET', '/tasks', { as: asAdmin });
  assert.equal(list.status, 200);
  const row = list.body.data.find((/** @type {{ id: number }} */ t) => t.id === created.id);
  assert.ok(row, 'die angelegte Aufgabe steht in der Liste');

  for (const field of CREATOR_FIELDS) {
    assert.ok(field in row, `${field} fehlt in GET /tasks - ohne den JOIN bleibt die Karte namenlos`);
  }
  assert.equal(row.created_by, ADMIN);
  assert.equal(row.created_by_name, 'admin');
  assert.equal(row.created_by_color, '#FF3B30');
});

test('der Ersteller ist die Person, die POST geschickt hat - nicht die zugewiesene', async () => {
  // Genau diese Verwechslung ist der Grund, warum der Name auf der Karte ein
  // Etikett traegt: zugewiesen MEMBER, erstellt von ADMIN.
  const created = await createTask('Adminperson legt an, Mitglied macht', {
    as: asAdmin, assigned_to: MEMBER,
  });

  const detail = await call('GET', `/tasks/${created.id}`, { as: asAdmin });
  assert.equal(detail.status, 200);
  const row = detail.body.data;

  assert.equal(row.created_by, ADMIN, 'erstellt hat die Adminperson');
  assert.equal(row.created_by_name, 'admin');
  assert.equal(row.assigned_to, MEMBER, 'zugewiesen ist das Mitglied');
  assert.equal(row.assigned_name, 'member');
  assert.notEqual(row.created_by_name, row.assigned_name,
    'die Probe braucht zwei verschiedene Personen, sonst sagt sie nichts');
});

test('GET /tasks/:id: die Ersteller-Felder stehen auch an der einzelnen Aufgabe', async () => {
  const created = await createTask('einzeln gelesen', { as: asMember });
  const detail = await call('GET', `/tasks/${created.id}`, { as: asAdmin });
  assert.equal(detail.status, 200);
  for (const field of CREATOR_FIELDS) {
    assert.ok(field in detail.body.data, `${field} fehlt in GET /tasks/:id`);
  }
  assert.equal(detail.body.data.created_by_name, 'member');
});

test('Unteraufgaben tragen ihren eigenen Ersteller', async () => {
  const parent = await createTask('Elternaufgabe', { as: asAdmin });
  const child = await createTask('Unteraufgabe', { as: asMember, parent_task_id: parent.id });

  const detail = await call('GET', `/tasks/${parent.id}`, { as: asAdmin });
  assert.equal(detail.status, 200);
  const subtasks = detail.body.data.subtasks ?? [];
  const sub = subtasks.find((/** @type {{ id: number }} */ t) => t.id === child.id);
  assert.ok(sub, `die Unteraufgabe steht am Elternteil: ${JSON.stringify(subtasks.map((/** @type {{ id: number }} */ t) => t.id))}`);
  for (const field of CREATOR_FIELDS) {
    assert.ok(field in sub, `${field} fehlt an der Unteraufgabe`);
  }
  assert.equal(sub.created_by_name, 'member', 'die Unteraufgabe nennt ihren eigenen Ersteller, nicht den des Elternteils');
});

test('der Ersteller einer gelisteten Aufgabe kann nie fehlen: created_by ist NOT NULL und CASCADE', async () => {
  // DAS IST DER GRUND, WARUM DIE KARTE KEINEN ERSATZNAMEN BRAUCHT.
  // `created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  // (server/db.js): eine Aufgabe ohne Ersteller gibt es nicht, und mit dem
  // geloeschten Mitglied geht die Aufgabe selbst. Anders als `assigned_to`,
  // das ON DELETE SET NULL traegt - dort IST der leere Fall moeglich.
  const geloescht = seedUser('vergaenglich', 'member');
  const created = await createTask('von einem spaeter geloeschten Mitglied', {
    as: { id: geloescht, role: 'member' },
  });

  // NOT NULL: der Ersteller laesst sich nicht nachtraeglich entfernen.
  assert.throws(
    () => db.prepare('UPDATE tasks SET created_by = NULL WHERE id = ?').run(created.id),
    /NOT NULL constraint failed: tasks\.created_by/,
    'created_by ist NOT NULL - faellt das weg, braucht die Karte einen Ersatznamen',
  );

  // CASCADE: mit dem Mitglied geht die Aufgabe, sie bleibt nicht namenlos stehen.
  db.prepare('DELETE FROM users WHERE id = ?').run(geloescht);
  const list = await call('GET', '/tasks', { as: asAdmin });
  assert.equal(list.body.data.find((/** @type {{ id: number }} */ t) => t.id === created.id), undefined,
    'die Aufgabe geht mit ihrem Ersteller (ON DELETE CASCADE)');
});

test('das Dashboard traegt die Ersteller-Felder NICHT an den dringenden Aufgaben (Review zu #2451)', async () => {
  // tasksOverviewSlice() liest diese Spalten nicht (server/services/tasks-slices.ts),
  // und kein Code der Uebersicht zeigt sie an - das deliberate "ohne Bild" von
  // DashboardTask gilt fuer den Ersteller genauso wie fuer die Zugewiesenen.
  // Vorher stand der JOIN auch hier, obwohl nichts ihn las; das kostete 16
  // Golden-Fixtures und eine Fingerprint-Zeile ohne Nutzen.
  const created = await createTask('dringend fuer das Dashboard', { as: asAdmin });

  const dashboard = await call('GET', '/dashboard', { as: asAdmin });
  assert.equal(dashboard.status, 200);
  const row = dashboard.body.urgentTasks.find((/** @type {{ id: number }} */ t) => t.id === created.id);
  assert.ok(row, 'die angelegte Aufgabe steht unter den dringenden - die Dashboard-Karte bliebe sonst leer');

  for (const field of CREATOR_FIELDS) {
    assert.ok(!(field in row), `${field} steht am Dashboard - die Uebersicht zeigt den Ersteller nirgends an`);
  }
});

// #3215, Punkt 1: von der Uebersicht und aus dem Kalender laeuft `render()` der
// Aufgabenseite nicht. Ohne einen eigenen, frischen Lader (ensureAwayMeta)
// bliebe state.showCreator beim Anfangswert `false`, oder beim Stand vor dem
// Umschalten der Einstellung, bis jemand die Aufgabenseite selbst besucht.
// Beide Richtungen, jeweils mit dem GEGENTEIL als altem Stand: gemessen an den
// Zeilen, die die Leseansicht wirklich bekommt.
for (const [setting, stale] of [[true, false], [false, true]]) {
  test(`#3215: eine Aufgabe, von aussen geoeffnet, folgt der frischen Ersteller-Einstellung (${setting ? 'an' : 'aus'})`, async () => {
    const g = /** @type {any} */ (globalThis);
    const before = { api: g.__apiStub, view: g.__openDetailView, sheets: Object.getOwnPropertyDescriptor(g.document, 'styleSheets'), window: g.window };
    /** @type {any} */
    let view = null;
    /** @type {string[]} */
    const asked = [];
    g.__openDetailView = (/** @type {any} */ options) => { view = options; };
    g.__apiStub = {
      get: async (/** @type {string} */ path) => {
        asked.push(path);
        if (path === '/tasks/77') {
          return { data: { id: 77, title: 'Muell', status: 'open', priority: 'none', created_by: 802, created_by_name: 'Ben', created_at: '2026-11-02T08:00:00Z' } };
        }
        if (path === '/preferences') return { data: { tasks_show_creator: setting } };
        return { data: null };
      },
    };
    Object.defineProperty(g.document, 'styleSheets', { configurable: true, value: [{ href: '/styles/tasks.css' }] });
    g.window ??= { yuvomi: {} };
    tasksPage.state.showCreator = stale;
    try {
      await openTaskById(77, { user: { id: 801, role: 'member' } });
      assert.ok(asked.includes('/preferences'), 'die Einstellung kommt frisch vom Server');
      const row = view?.sections.find((/** @type {any} */ s) => s?.label === 'tasks.createdByLabel');
      if (setting) assert.match(row?.value ?? '', /^Ben /, 'die Leseansicht nennt den Ersteller');
      else assert.equal(row, undefined, 'die Leseansicht nennt keinen Ersteller');
    } finally {
      g.__apiStub = before.api;
      g.__openDetailView = before.view;
      if (before.window === undefined) delete g.window;
      if (before.sheets) Object.defineProperty(g.document, 'styleSheets', before.sheets);
      else delete g.document.styleSheets;
      tasksPage.state.showCreator = false;
    }
  });
}

test('der Client-Filter vergleicht created_by, nicht den Namen', async () => {
  // Der Filterwert ist eine id (`state.filters.creator`), und der Vergleich
  // muss auf `created_by` gehen: auf den Namen verglichen trennten zwei
  // Mitglieder gleichen Namens nicht, und ein umbenanntes Mitglied verlor
  // seine Aufgaben aus dem Filter. Gegen die echte Funktion statt gegen den
  // Quelltext: zwei Mitglieder namens "Sam", nur eines gefiltert.
  const samOne = { id: 901, created_by: 901, title: 'Sam A' };
  const samTwo = { id: 902, created_by: 902, title: 'Sam B' };
  tasksPage.state.tasks = [samOne, samTwo];
  tasksPage.state.dueToday = false;
  tasksPage.state.searchQuery = '';
  tasksPage.state.filters = { ...tasksPage.state.filters, creator: 901 };
  tasksPage.state.showCreator = true; // der Filter wirkt nur mit der Einstellung
  try {
    const result = tasksPage.filteredTasks();
    assert.deepEqual(result.map((/** @type {{ id: number }} */ t) => t.id), [901],
      'der Ersteller-Filter muss nach created_by trennen, nicht nach Namen - beide heissen Sam');
  } finally {
    tasksPage.state.filters = { ...tasksPage.state.filters, creator: null };
    tasksPage.state.showCreator = false;
    tasksPage.state.tasks = [];
  }
});

// --------------------------------------------------------
// Die Einstellung "Ersteller in der Aufgabenliste anzeigen" (#2451, Review
// Punkt 4): aus heisst aus - auch fuer einen Filter, der VOR dem Ausschalten
// gesetzt oder gemerkt wurde. Ohne sichtbare Ersteller-Gruppe gibt es keinen
// "Alle"-Chip, also keinen Weg zurueck aus einem solchen Filter.

const RECENT_KEY = 'yuvomi:recentTaskFilters';
const EMPTY_SET = { status: [], priority: [], assigned_to: [], category: [], tags: [] };
const ANNA = { id: 801, display_name: 'Anna', avatar_color: '#FF3B30' };
const BEN  = { id: 802, display_name: 'Ben',  avatar_color: '#007AFF' };

/**
 * Liste mit zwei Erstellern, Einstellung wie angegeben, gemerkte Sets.
 * @param {{ showCreator: boolean, recent?: Array<Record<string, unknown>> }} options
 */
function creatorPage({ showCreator, recent = [] }) {
  store.clear();
  store.set(RECENT_KEY, JSON.stringify(recent.map((set) => ({ ...EMPTY_SET, ...set }))));
  Object.assign(tasksPage.state, {
    viewMode: 'list', currentUserId: ANNA.id, showFuture: false, dueToday: false,
    searchQuery: '', groupMode: 'category', bulkSelectMode: false, filterSheet: null,
    loadError: null, metaStale: { users: false, categories: false, tags: false },
    users: [ANNA, BEN], categories: [], allTags: [],
    tasks: [
      { id: 1, title: 'von Anna', status: 'open', created_by: ANNA.id, created_by_name: 'Anna' },
      { id: 2, title: 'von Ben',  status: 'open', created_by: BEN.id,  created_by_name: 'Ben' },
    ],
    filters: { ...EMPTY_SET, status: ['open'], creator: null },
    showCreator,
  });
}

/** Die Beschriftungen der gemerkten Sets im Filterblatt. */
function recentChipLabels() {
  const recent = tasksPage.filterSheetGroups().find((/** @type {{ heading: string }} */ g) => g.heading === 'tasks.filterGroupRecent');
  return recent ? [...recent.html.matchAll(/data-recent-filter="[^"]*">([^<]*)</g)].map((m) => m[1]) : [];
}

test('Einstellung aus: ein gemerktes Set nennt den Ersteller nicht und setzt ihn nicht', async () => {
  creatorPage({ showCreator: false, recent: [{ status: ['open'], creator: BEN.id }, { creator: BEN.id }] });

  const labels = recentChipLabels();
  assert.ok(labels.length > 0, 'das Set mit Status bleibt als Chip stehen');
  assert.ok(labels.every((label) => !label.includes('Ben')),
    `ein Chip nennt den Ersteller, obwohl die Einstellung aus ist: ${JSON.stringify(labels)}`);
  assert.equal(labels.length, 1, 'ein Set, das NUR aus dem Ersteller bestand, ist ohne ihn leer und kein Chip');

  // Anwenden: auch ein Chip, der noch den Ersteller traegt (vor dem Ausschalten
  // gezeichnet), setzt keinen Filter, den das Blatt nicht zeigt.
  const chip = {
    dataset: { recentFilter: JSON.stringify({ ...EMPTY_SET, status: ['open'], creator: BEN.id }) },
    closest(/** @type {string} */ sel) { return sel === '[data-recent-filter]' ? this : null; },
  };
  const container = { querySelector: () => null, querySelectorAll: () => [] };
  await tasksPage.onFilterSheetClick({ target: chip }, container);
  assert.equal(tasksPage.state.filters.creator, null, 'der Ersteller-Filter wird beim Anwenden verworfen');
  assert.deepEqual(tasksPage.state.filters.status, ['open'], 'der Rest des Sets wirkt');
  assert.equal(tasksPage.activeFilterCount(), 0);
});

test('Einstellung aus: ein vorher gesetzter Ersteller-Filter engt die Liste nicht mehr ein', () => {
  // Der Filter lebt im Seitenzustand ueber einen Seitenwechsel hinweg; wird
  // die Einstellung inzwischen ausgeschaltet, steht keine Gruppe mehr da, die
  // ihn zeigt oder aufhebt.
  creatorPage({ showCreator: false });
  tasksPage.state.filters.creator = BEN.id;
  assert.deepEqual(tasksPage.filteredTasks().map((/** @type {{ id: number }} */ t) => t.id), [1, 2],
    'ein unsichtbarer Filter darf die Liste nicht einengen');
  assert.equal(tasksPage.activeFilterCount(), 0, 'und "Filter (n)" zaehlt ihn nicht');

  // Gegenprobe: mit der Einstellung an wirkt derselbe Filter, und er ist sichtbar.
  tasksPage.state.showCreator = true;
  assert.deepEqual(tasksPage.filteredTasks().map((/** @type {{ id: number }} */ t) => t.id), [2]);
  assert.equal(tasksPage.activeFilterCount(), 1);
  assert.ok(tasksPage.filterSheetGroups().some((/** @type {{ heading: string }} */ g) => g.heading === 'tasks.filterCreatorLabel'));
  tasksPage.state.filters.creator = null;
});

test('Einstellung an: das gemerkte Set nennt den Ersteller und setzt ihn', async () => {
  creatorPage({ showCreator: true, recent: [{ status: ['open'], creator: BEN.id }] });
  const labels = recentChipLabels();
  assert.ok(labels.some((label) => label.includes('Ben')), `der Chip nennt den Ersteller: ${JSON.stringify(labels)}`);
  const chip = {
    dataset: { recentFilter: JSON.stringify({ ...EMPTY_SET, status: ['open'], creator: BEN.id }) },
    closest(/** @type {string} */ sel) { return sel === '[data-recent-filter]' ? this : null; },
  };
  await tasksPage.onFilterSheetClick({ target: chip }, { querySelector: () => null, querySelectorAll: () => [] });
  assert.equal(tasksPage.state.filters.creator, BEN.id);
  tasksPage.state.filters.creator = null;
});

// #3215, Punkt 3: ein Klick auf einen Ersteller-Chip merkt das Set wie jede
// andere Achse (toggleValueFilter, toggleTagFilter). Der Zweig setzte frueher
// nur den Filter und rief saveRecentFilter() nicht auf.
test('#3215: ein Ersteller-Chip im Filterblatt merkt das Set, wie jede andere Achse', async () => {
  creatorPage({ showCreator: true });
  const chip = {
    dataset: { filter: 'creator', value: String(BEN.id) },
    closest(/** @type {string} */ sel) { return sel === '[data-filter]' ? this : null; },
  };
  await tasksPage.onFilterSheetClick({ target: chip }, { querySelector: () => null, querySelectorAll: () => [] });
  assert.equal(tasksPage.state.filters.creator, BEN.id, 'der Filter selbst wird gesetzt');
  // Pro Konto gemerkt (#3588) - derselbe Schluessel wie creatorPage() ihn mit
  // ANNA.id anlegt.
  const recent = JSON.parse(store.get(`${RECENT_KEY}:${ANNA.id}`) ?? '[]');
  assert.ok(recent.some((/** @type {{ creator: number }} */ set) => set.creator === BEN.id),
    `das gemerkte Set nennt den Ersteller, wie bei jeder anderen Achse: ${JSON.stringify(recent)}`);
  tasksPage.state.filters.creator = null;
});

// Codex-Review zu #3223: `/tasks/meta/options` nennt nur AKTIVE Mitglieder,
// state.users enthaelt ein deaktiviertes Mitglied deshalb nicht mehr - aber
// seine Aufgaben stehen mit seinem Namen (created_by_name) weiter in der
// geladenen Liste, derselben Quelle, aus der die Ersteller-Chips selbst ihre
// Namen ziehen (creatorMap oben). Das gemerkte Chip-Label muss von dort
// denselben Namen holen, sonst zeigt es nur den Rest des Sets ("Offen"),
// waehrend der Ersteller-Filter beim Klick trotzdem weiter mitsetzt.
test('ein gemerktes Set nennt auch einen deaktivierten Ersteller (Chip-Label aus der geladenen Liste)', () => {
  creatorPage({ showCreator: true, recent: [{ status: ['open'], creator: BEN.id }] });
  tasksPage.state.users = [ANNA]; // Ben ist deaktiviert: nicht mehr in state.users
  const labels = recentChipLabels();
  assert.ok(labels.some((label) => label.includes('Ben')),
    `der Chip nennt den deaktivierten Ersteller trotzdem: ${JSON.stringify(labels)}`);
});

// --------------------------------------------------------
// Wo der Ersteller erscheint, entscheidet die Einstellung - an allen drei
// Stellen, gemessen am Markup bzw. Rueckgabewert der echten Renderer: Karte
// (renderTaskCard), Filtergruppe (filterSheetGroups) und Detailzeile
// (creatorDetailRow). Ein Ein-Personen-Haushalt zeigt ihn nie.

const { setHouseholdSize } = await import('../public/utils/household.ts');
const { __test: taskDetail } = await import('../public/components/task-detail.ts');

/** setHouseholdSize spiegelt an `document.documentElement` - mehr DOM braucht es nicht. */
function householdOf(/** @type {number} */ size) {
  const before = globalThis.document;
  globalThis.document = /** @type {any} */ ({ documentElement: { classList: { toggle() {}, remove() {} } } });
  try { setHouseholdSize(size); } finally { globalThis.document = before; }
}

const BENS_TASK = {
  id: 2, title: 'von Ben', status: 'open', priority: 'medium', category: 'household',
  created_by: BEN.id, created_by_name: 'Ben', created_by_color: BEN.avatar_color,
  created_at: '2026-12-01T10:00:00Z', subtask_total: 0, tags: [],
};

test('Karte: der Ersteller steht nur mit der Einstellung und nur im Mehr-Personen-Haushalt', () => {
  householdOf(2);
  creatorPage({ showCreator: true });
  assert.match(markupOf(tasksPage.renderTaskCard(BENS_TASK)), /task-card__creator[^]*Ben/,
    'Gegenprobe: mit der Einstellung an traegt die Karte den Ersteller');

  tasksPage.state.showCreator = false;
  assert.doesNotMatch(markupOf(tasksPage.renderTaskCard(BENS_TASK)), /task-card__creator/,
    'Einstellung aus: die Karte nennt keinen Ersteller');

  tasksPage.state.showCreator = true;
  householdOf(1);
  assert.doesNotMatch(markupOf(tasksPage.renderTaskCard(BENS_TASK)), /task-card__creator/,
    'allein im Haushalt gibt es nur einen Ersteller - kein Name');
  householdOf(2);
});

test('Filterblatt: die Ersteller-Gruppe steht nur mit der Einstellung', () => {
  householdOf(2);
  creatorPage({ showCreator: true });
  const headings = () => tasksPage.filterSheetGroups().map((/** @type {{ heading: string }} */ g) => g.heading);
  assert.ok(headings().includes('tasks.filterCreatorLabel'),
    'Gegenprobe: zwei Ersteller in der Liste, Einstellung an - die Gruppe steht');

  tasksPage.state.showCreator = false;
  assert.ok(!headings().includes('tasks.filterCreatorLabel'), 'Einstellung aus: keine Ersteller-Gruppe');
});

test('Detailansicht: die Ersteller-Zeile steht nur mit der Einstellung und nur im Mehr-Personen-Haushalt', () => {
  householdOf(2);
  const on = taskDetail.creatorDetailRow(BENS_TASK, { showCreator: true });
  assert.equal(on?.icon, 'user-pen', 'Gegenprobe: mit der Einstellung an steht die Zeile');
  assert.match(on.value, /^Ben · /);

  assert.equal(taskDetail.creatorDetailRow(BENS_TASK, { showCreator: false }), null, 'Einstellung aus: keine Zeile');

  householdOf(1);
  assert.equal(taskDetail.creatorDetailRow(BENS_TASK, { showCreator: true }), null,
    'allein im Haushalt: keine Zeile, auch mit der Einstellung an');
  householdOf(2);
});
