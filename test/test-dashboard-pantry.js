/**
 * Modul: Vorrat - Dashboard-Widget „Läuft bald ab"
 * Zweck: Die Kachel, die die Critique vom 2026-09-23 als fehlend fand: der
 *        Vorrat ist das einzige Küchenmodul mit echten täglichen Fristen und
 *        hatte keine. Geprüft werden vier Dinge, jedes an seiner eigenen Naht:
 *
 *        1. Registrierung - Widget-Liste, Standardgröße, ab Werk AUSgeblendet,
 *           Modulzuordnung für Rechte und Modulschalter, Renderer im Dispatch.
 *        2. Payload - `pantryExpiring` aus GET /dashboard: abgelaufen zuerst,
 *           dann nach Resttagen; Horizont = EXPIRY_SOON_DAYS (inklusiv);
 *           ohne MHD und leere Chargen fallen heraus; Deckel der Liste, aber
 *           die Zahlen zählen ungedeckelt.
 *        3. Tagesgrenze - „heute" ist der Tag der HAUSHALTSZONE, nicht der
 *           UTC-Tag; gemessen mit einer Uhr kurz nach Mitternacht Berlin und
 *           einer kurz vor Mitternacht Los Angeles.
 *        4. Rechte - Modul `none` und ein Token ohne Vorrats-Scope liefern die
 *           leere Form; `read` ist keine Sperre.
 *        Dazu der Renderer (Zeilendeckel je Größe, „+N weitere" gegen die
 *        SERVER-Gesamtzahl, Ton nach Dringlichkeit, Deep-Link je Zeile) und der
 *        Filter-Deep-Link der Vorratsseite, auf den die Zeilen zeigen.
 *
 *        Die Datenbasis ist bewusst die Charge (eine `pantry_items`-Zeile):
 *        das Haushalts-Produkt über der Charge (#1448) steht noch aus, die
 *        Kachel gruppiert deshalb nichts.
 * Ausführen: npm run test:dashboard-pantry
 */
import test, { mock } from 'node:test';
import { markupOf } from './lit-markup.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { register } from 'node:module';
import Database from 'better-sqlite3-multiple-ciphers';
import { parseHtml, select, sheet } from './css-cascade.js';
import { readFileSync } from './read-source.js';

register('./test-browser-loader.mjs', import.meta.url);

process.env.DB_PATH = ':memory:';
process.env.SESSION_SECRET = 'dashboard-pantry-test-secret';

const widgets = await import('../public/utils/dashboard-widgets.ts');
const { PERMISSION_WIDGETS, resolvePermissions, buildSessionModuleAccess } = await import('../server/authorize/index.ts');
const { EXPIRY_SOON_DAYS, pantryFilterFromSearch } = await import('../public/utils/pantry-status.ts');
const { __test } = await import('../public/pages/dashboard/index.ts');
const { renderPantryWidget, listRowCap } = __test;

const src = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** @typedef {import('../public/pages/dashboard/state.ts').OverviewData} OverviewData */

// --------------------------------------------------------------------------
// 1. Registrierung
// --------------------------------------------------------------------------

test('Registrierung: pantry steht in WIDGET_IDS, ab Werk ausgeblendet, als hohe Liste', () => {
  assert.ok(widgets.WIDGET_IDS.includes('pantry'), 'WIDGET_IDS fehlt pantry');
  // Eine Id, die in DEFAULT_HIDDEN_WIDGETS FEHLT, ist nach dem Update in jedem
  // bestehenden Haushalt eingeblendet (normalizeDashboardConfig ergänzt sie mit
  // defaultWidgetVisible) - die Anti-Referenz ist das überladene Dashboard.
  assert.ok(widgets.DEFAULT_HIDDEN_WIDGETS.has('pantry'), 'pantry muss ein Opt-in im Anpassen-Tray sein');
  assert.equal(widgets.DEFAULT_WIDGET_CONFIG.find((w) => w.id === 'pantry')?.visible, false,
    'das Standard-Layout zeigt die Kachel nicht');
  assert.equal(widgets.defaultWidgetSize('pantry'), '1x2', 'eine Liste braucht Höhe, nicht Breite (wie waste/birthdays)');
});

test('Registrierung: ein Bestandslayout ohne pantry bekommt die Kachel ausgeblendet dazu', () => {
  const bestand = widgets.DEFAULT_WIDGET_CONFIG
    .filter((w) => w.id !== 'pantry')
    .map((w, i) => ({ ...w, order: i }));
  const merged = widgets.normalizeDashboardConfig(bestand);
  const pantry = merged.find((w) => w.id === 'pantry');
  assert.ok(pantry, 'die neue Id wird ergänzt');
  assert.equal(pantry.visible, false, 'und zwar AUSgeblendet');
  // `isUserOrderedConfig` gibt es seit dem dichten Raster nicht mehr (a1); was
  // bleibt, ist die Default-Position des Neuzugangs: hinter dem Einkauf.
  const ids = merged.map((w) => w.id);
  assert.equal(ids.indexOf('pantry'), ids.indexOf('shopping') + 1, 'die Ergänzung steht an ihrer Default-Position');
});

test('Registrierung: Rechte hängen am Modul pantry', () => {
  assert.deepEqual(PERMISSION_WIDGETS.find((w) => w.id === 'pantry'), { id: 'pantry', module: 'pantry' },
    'ein gesperrter Vorrat muss auch die Kachel sperren (#467)');
});

test('Registrierung: Modulschalter, Dispatch, Beschriftung und Ton sind verdrahtet', async () => {
  const { isWidgetModuleEnabled, widgetLabel } = await import('../public/pages/dashboard/widgets.ts');
  const perms = await import('../public/permissions.ts');
  const { dashboardTileRenderers, dashboardTileListed, renderWidgetBody } = __test;
  const prevWindow = globalThis.window;
  /** @type {string[]} */
  let disabled = [];
  globalThis.window = /** @type {any} */ ({ yuvomi: { isModuleDisabled: /** @param {string} m */ (m) => disabled.includes(m) } });
  perms.setPermissions({ admin: true, modules: {}, widgets: {}, capabilities: {} });
  try {
    const items = [-2, -1, 0, 1, 2].map((d, i) => row(i + 1, d));
    /** @type {any} */
    const data = { pantryExpiring: slice(items, 8) };
    /** @param {string} size */
    const tile = (size) => ({ id: 'pantry', visible: true, order: 0, size });
    const renderers = dashboardTileRenderers([tile('1x2')], data, null, 'EUR');
    assert.equal(dashboardTileListed(tile('1x2'), renderers), true, 'eingeschaltet steht die Kachel im Raster');
    // Der Renderer bekommt die Groesse der Kachel, sonst greift der Zeilendeckel nicht.
    for (const size of ['1x1', '1x2']) {
      assert.equal(markupOf(renderWidgetBody(tile(size), renderers)), markupOf(renderPantryWidget(data.pantryExpiring, size)), size);
    }
    assert.notEqual(markupOf(renderWidgetBody(tile('1x1'), renderers)), markupOf(renderWidgetBody(tile('1x2'), renderers)));
    // Ein abgeschalteter Vorrat nimmt die Kachel aus Raster UND Tray (beide fragen isWidgetModuleEnabled).
    disabled = ['pantry'];
    assert.equal(isWidgetModuleEnabled('pantry'), false, 'Modulschalter Vorrat aus: die Kachel ist nicht verfuegbar');
    assert.equal(dashboardTileListed(tile('1x2'), renderers), false);
    disabled = ['shopping'];
    assert.equal(isWidgetModuleEnabled('pantry'), true, 'ein anderes Modul nimmt sie nicht mit');
    assert.equal(widgetLabel('pantry'), 'dashboard.pantryExpiringTitle', 'widgetLabel (Tray, Fehlerkachel)');
    // Familienton kitchen: der Akzent der gezeichneten Kachel loest zum Ton des Vorrats auf.
    const css = sheet('dashboard.css');
    const [drawn] = select(parseHtml(markupOf(renderPantryWidget(slice([row(1, 0)]), '1x2'))), '.widget');
    assert.equal(css.value(drawn, '--widget-accent'), css.resolve('var(--module-pantry)'));
  } finally {
    perms.clearPermissions();
    globalThis.window = prevWindow;
  }
});

// Die Rechteverwaltung (settings/pages/admin-permissions.ts) nennt die Kachel
// beim selben Namen wie die Uebersicht. Ihre Beschriftung ist nicht exportiert
// (WIDGET_LABEL_KEYS, widgetLabel), deshalb bleibt hier der Text-Leser.
test('Registrierung: die Rechteverwaltung nennt die Kachel beim selben Namen', () => {
  const admin = src('../public/settings/pages/admin-permissions.ts');
  assert.match(admin, /pantry: 'dashboard\.pantryExpiringTitle'/, 'die Rechteverwaltung nennt die Kachel beim selben Namen');
});

// --------------------------------------------------------------------------
// Server: echter Router gegen eine migrierte In-Memory-DB
// --------------------------------------------------------------------------

const { MIGRATIONS, get, _setTestDatabase } = await import('../server/db.js');
const { createCalendarApp } = await import('./calendar-app.js');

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
  for (const migration of migrations) {
    if (typeof migration.up === 'function') migration.up(database);
    else database.exec(migration.up);
    if (typeof migration.afterUp === 'function') migration.afterUp(database);
    database.prepare('INSERT INTO schema_migrations (version, description) VALUES (?, ?)')
      .run(migration.version, migration.description);
  }
  return database;
}

const moduleDatabase = get();
const db = buildMigratedDatabase(MIGRATIONS);
_setTestDatabase(db);
moduleDatabase.close();

const MEMBER = db.prepare(`
  INSERT INTO users (username, display_name, password_hash, avatar_color, role, family_role)
  VALUES (?, 'Mitglied', 'hash', '#7C3AED', 'member', 'parent')
`).run(`pantry-member-${randomUUID()}`).lastInsertRowid;

let tokenScopes = null;
// createCalendarApp (test/calendar-app.js): echter Praefix, defaultEmptyBody und
// der zentrale Fehlerhandler, wie validateRequest() sie braucht (#2810).
const app = await createCalendarApp({
  mount: ['dashboard'],
  auth: (req, _res, next) => {
    const user = db.prepare('SELECT id, role, family_role FROM users WHERE id = ?').get(MEMBER);
    req.authUserId = user.id;
    req.authRole = user.role;
    req.session = { userId: user.id, role: user.role };
    req.sessionModuleAccess = buildSessionModuleAccess(resolvePermissions(db, user));
    req.authScopes = tokenScopes;
    next();
  },
});
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${server.address().port}/api/v1/dashboard/`;

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
});

async function dashboard() {
  const res = await fetch(endpoint);
  assert.equal(res.status, 200);
  return res.json();
}

// Die Uhr steht fest - „heute" darf nicht mit dem Kalender kippen, und die
// Zonen-Tests brauchen einen Zeitpunkt, an dem Haushaltstag und UTC-Tag
// auseinanderfallen. Nur `Date` wird gemockt; die Timer des HTTP-Servers
// laufen weiter.
function withClock(iso, zone, fn) {
  return async () => {
    db.prepare("INSERT OR REPLACE INTO sync_config (key, value) VALUES ('household_timezone', ?)").run(zone);
    mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
    try {
      await fn();
    } finally {
      mock.timers.reset();
    }
  };
}

const LOC_FRIDGE = db.prepare("SELECT id FROM pantry_locations WHERE name = 'Kühlschrank'").get().id;

function seedItem(name, expiresOn, { quantity = 1, unit = 'pcs', location = LOC_FRIDGE, notes = null } = {}) {
  return db.prepare(`
    INSERT INTO pantry_items (name, quantity, unit, location_id, expires_on, notes, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(name, quantity, unit, location, expiresOn, notes, MEMBER).lastInsertRowid;
}

function clearItems() {
  db.prepare('DELETE FROM pantry_items').run();
}

// Bezugstag des Haushalts in allen Payload-Tests: 2026-09-23 (Europe/Berlin,
// 12:00 Uhr - weit weg von jeder Tagesgrenze).
const NOON_BERLIN = '2026-09-23T10:00:00.000Z';

test('Payload: abgelaufen zuerst, dann nach Resttagen - mit days_left aus dem Haushaltstag', withClock(NOON_BERLIN, 'Europe/Berlin', async () => {
  clearItems();
  seedItem('Joghurt', '2026-09-26');
  seedItem('Milch', '2026-09-22');
  seedItem('Sahne', '2026-09-23');
  seedItem('Quark', '2026-09-10');
  seedItem('Butter', '2026-09-24');

  const { pantryExpiring } = await dashboard();
  assert.deepEqual(pantryExpiring.items.map((i) => [i.name, i.days_left]), [
    ['Quark', -13], ['Milch', -1], ['Sahne', 0], ['Butter', 1], ['Joghurt', 3],
  ]);
  assert.equal(pantryExpiring.total, 5);
  assert.equal(pantryExpiring.expiredCount, 2);
  assert.equal(pantryExpiring.todayCount, 1);
}));

test('Payload: Horizont ist EXPIRY_SOON_DAYS inklusiv - Tag 7 drin, Tag 8 draussen', withClock(NOON_BERLIN, 'Europe/Berlin', async () => {
  assert.equal(EXPIRY_SOON_DAYS, 7, 'Vorbedingung: die Schwelle der Vorratsseite');
  clearItems();
  seedItem('Tag sieben', '2026-09-30');
  seedItem('Tag acht', '2026-10-01');
  seedItem('In zwanzig Tagen', '2026-10-13');

  const { pantryExpiring } = await dashboard();
  assert.deepEqual(pantryExpiring.items.map((i) => i.name), ['Tag sieben'],
    'die Kachel zeigt genau das, was die Vorratsseite als „läuft bald ab" markiert');
  assert.equal(pantryExpiring.total, 1);
}));

test('Payload: ohne MHD und leere Chargen stehen nicht in der Liste', withClock(NOON_BERLIN, 'Europe/Berlin', async () => {
  clearItems();
  seedItem('Salz', null);
  seedItem('Aufgebraucht', '2026-09-24', { quantity: 0 });
  seedItem('Eier', '2026-09-25', { quantity: 6 });

  const { pantryExpiring } = await dashboard();
  assert.deepEqual(pantryExpiring.items.map((i) => i.name), ['Eier'],
    'eine leere Charge hat nichts mehr, das ablaufen könnte');
  assert.equal(pantryExpiring.total, 1);
}));

test('Payload: die Liste ist gedeckelt, die Zahlen nicht', withClock(NOON_BERLIN, 'Europe/Berlin', async () => {
  clearItems();
  for (let i = 0; i < 9; i += 1) seedItem(`Artikel ${i}`, i < 7 ? '2026-09-20' : '2026-09-23');

  const { pantryExpiring } = await dashboard();
  assert.equal(pantryExpiring.items.length, listRowCap('2x2'),
    'der Server liefert die größte Fassung der Kachel, nicht mehr');
  assert.equal(pantryExpiring.total, 9, 'die Gesamtzahl zählt über den Deckel hinaus');
  assert.equal(pantryExpiring.expiredCount, 7);
  assert.equal(pantryExpiring.todayCount, 2);
  // Heute ablaufende stehen hinter sieben abgelaufenen und damit ausserhalb der
  // Liste - das Heute-Blatt bekommt sie trotzdem, aus einem eigenen Feld.
  assert.deepEqual(pantryExpiring.todayItems.map((i) => i.name).sort(), ['Artikel 7', 'Artikel 8']);
}));

test('Payload: schlank - nur die Felder, die Kachel und Heute-Blatt brauchen', withClock(NOON_BERLIN, 'Europe/Berlin', async () => {
  clearItems();
  seedItem('Frischkäse', '2026-09-23', { quantity: 200, unit: 'g', notes: 'Notiz bleibt auf der Vorratsseite' });

  const { pantryExpiring } = await dashboard();
  assert.deepEqual(Object.keys(pantryExpiring.items[0]).sort(),
    ['days_left', 'expires_on', 'id', 'location_icon', 'location_name', 'name', 'quantity', 'unit']);
  assert.equal(pantryExpiring.items[0].location_name, 'Kühlschrank');
  assert.ok(!JSON.stringify(pantryExpiring).includes('Notiz bleibt'), 'Notizen reisen nicht mit');
  assert.deepEqual(pantryExpiring.todayItems, [{ id: pantryExpiring.items[0].id, name: 'Frischkäse', quantity: 200, unit: 'g' }]);
}));

// --------------------------------------------------------------------------
// 3. Tagesgrenze der Haushaltszone
// --------------------------------------------------------------------------

test('Zonenrand: 00:30 in Berlin ist schon der 24. - der UTC-Tag (23.) wäre falsch', withClock('2026-09-23T22:30:00.000Z', 'Europe/Berlin', async () => {
  clearItems();
  seedItem('Gestern', '2026-09-23');
  seedItem('Heute', '2026-09-24');
  seedItem('Tag sieben', '2026-10-01');

  const { pantryExpiring } = await dashboard();
  assert.deepEqual(pantryExpiring.items.map((i) => [i.name, i.days_left]),
    [['Gestern', -1], ['Heute', 0], ['Tag sieben', 7]],
    'nach UTC stünde „Gestern" auf heute und „Tag sieben" ausserhalb des Horizonts');
  assert.equal(pantryExpiring.expiredCount, 1);
  assert.equal(pantryExpiring.todayCount, 1);
}));

test('Zonenrand: 20:00 in Los Angeles ist noch der 23. - UTC ist dort schon am 24.', withClock('2026-09-24T03:00:00.000Z', 'America/Los_Angeles', async () => {
  clearItems();
  seedItem('Heute', '2026-09-23');
  seedItem('Morgen', '2026-09-24');

  const { pantryExpiring } = await dashboard();
  assert.deepEqual(pantryExpiring.items.map((i) => [i.name, i.days_left]), [['Heute', 0], ['Morgen', 1]]);
  assert.equal(pantryExpiring.expiredCount, 0, 'nach UTC wäre „Heute" schon abgelaufen');
}));

// --------------------------------------------------------------------------
// 4. Rechte
// --------------------------------------------------------------------------

function setModuleAccess(access) {
  db.prepare(`
    INSERT OR REPLACE INTO access_permissions (subject_type, subject_id, resource_type, resource_key, access)
    VALUES ('user', ?, 'module', 'pantry', ?)
  `).run(String(MEMBER), access);
}

function clearModuleAccess() {
  db.prepare("DELETE FROM access_permissions WHERE subject_type = 'user' AND subject_id = ?").run(String(MEMBER));
}

const EMPTY = { items: [], todayItems: [], total: 0, expiredCount: 0, todayCount: 0 };

test('Rechte: Vorrat auf none liefert die leere Form, kein Name auf der Leitung', withClock(NOON_BERLIN, 'Europe/Berlin', async () => {
  clearItems();
  seedItem('Geheimer Kuchen', '2026-09-23');
  assert.equal((await dashboard()).pantryExpiring.total, 1, 'Vorbedingung: ohne Sperre steht er da');

  setModuleAccess('none');
  try {
    const body = await dashboard();
    assert.deepEqual(body.pantryExpiring, EMPTY);
    assert.ok(!JSON.stringify(body).includes('Geheimer Kuchen'));
  } finally {
    clearModuleAccess();
  }
}));

test('Rechte: nur lesen ist keine Sperre', withClock(NOON_BERLIN, 'Europe/Berlin', async () => {
  clearItems();
  seedItem('Brot', '2026-09-24');
  setModuleAccess('read');
  try {
    assert.equal((await dashboard()).pantryExpiring.items[0]?.name, 'Brot');
  } finally {
    clearModuleAccess();
  }
}));

test('Rechte: ein Token ohne pantry-Scope bekommt die leere Form, mit pantry:read die Liste', withClock(NOON_BERLIN, 'Europe/Berlin', async () => {
  clearItems();
  seedItem('Brot', '2026-09-24');
  tokenScopes = ['dashboard:read'];
  try {
    assert.deepEqual((await dashboard()).pantryExpiring, EMPTY);
    tokenScopes = ['dashboard:read', 'pantry:read'];
    assert.equal((await dashboard()).pantryExpiring.items[0]?.name, 'Brot');
  } finally {
    tokenScopes = null;
  }
}));

test('Fehlerpfad: eine scheiternde Vorratsabfrage setzt null und lässt den Rest stehen', withClock(NOON_BERLIN, 'Europe/Berlin', async () => {
  db.exec('ALTER TABLE pantry_items RENAME TO pantry_items_unavailable');
  try {
    const body = await dashboard();
    assert.equal(body.pantryExpiring, null, 'null ist der Fehler-Sentinel: die Kachel zeigt „erneut versuchen"');
    assert.ok(Array.isArray(body.users), 'der Rest der Übersicht kommt an');
  } finally {
    db.exec('ALTER TABLE pantry_items_unavailable RENAME TO pantry_items');
  }
}));

// --------------------------------------------------------------------------
// Renderer
// --------------------------------------------------------------------------

// `hasIcon()` fragt das Lucide-Register im Fenster: zwei bekannte Zeichen
// reichen, um den Rückfall für ein unbekanntes zu messen.
globalThis.window ??= {};
globalThis.window.lucide = { icons: { Refrigerator: {}, Package: {} } };

function row(id, daysLeft, overrides = {}) {
  return {
    id, name: `Artikel ${id}`, quantity: 1, unit: 'pcs', expires_on: `2026-09-${String(23 + daysLeft).padStart(2, '0')}`,
    days_left: daysLeft, location_name: 'Kühlschrank', location_icon: 'refrigerator', ...overrides,
  };
}

function slice(items, total = items.length) {
  return {
    items, todayItems: [], total,
    expiredCount: items.filter((i) => i.days_left < 0).length,
    todayCount: items.filter((i) => i.days_left === 0).length,
  };
}

// Was ohne Streckung steht: Zusatzzeilen (U14, `data-fill-row`) zeigt erst applyRowFill.
const zeilen = (html) => (html.match(/<div class="list-row pantry-widget-row"[^>]*>/g) || []).filter((tag) => !tag.includes('data-fill-row')).length;

test('Renderer: ein Ladefehler (null) wirft, damit die geteilte Fehlerkachel greift', () => {
  // Mit der eigenen Meldung - ein TypeError aus einem fehlenden Renderer wäre
  // auch ein Wurf und machte diesen Test vor dem Bau grün.
  assert.throws(() => markupOf(renderPantryWidget(null, '1x2')), /pantry widget slice failed to load/);
});

test('Renderer: leer ist ruhig und nennt den Horizont', () => {
  const html = markupOf(renderPantryWidget(slice([]), '1x2'));
  assert.match(html, /dashboard\.pantryExpiringEmpty\{"count":7\}|dashboard\.pantryExpiringEmpty\{"count":7\}/,
    'der Leerzustand sagt, wie weit die Kachel schaut');
  assert.doesNotMatch(html, /widget__badge/, 'keine 0-Badge neben einem Leerzustand');
  assert.doesNotMatch(html, /widget__empty-cta/, 'kein Handlungsknopf - die Kachel ist reine Anzeige');
});

test('Renderer: Zeilendeckel folgt der Kachelhöhe (listRowCap), 1x1 und 2x1 flach, 1x2 hoch', () => {
  const items = [-2, -1, 0, 1, 2].map((d, i) => row(i + 1, d));
  assert.equal(zeilen(markupOf(renderPantryWidget(slice(items, 8), '1x1'))), listRowCap('1x1'));
  assert.equal(zeilen(markupOf(renderPantryWidget(slice(items, 8), '2x1'))), listRowCap('2x1'));
  assert.equal(zeilen(markupOf(renderPantryWidget(slice(items, 8), '1x2'))), listRowCap('1x2'));
});

test('Renderer: Badge und „+N weitere" rechnen gegen die Server-Gesamtzahl', () => {
  const items = [-2, -1, 0, 1, 2].map((d, i) => row(i + 1, d));
  const flach = markupOf(renderPantryWidget(slice(items, 8), '1x1'));
  assert.match(flach, /widget__badge">8</, 'die Badge zählt alle im Horizont, nicht die gezeigten');
  assert.match(flach, /dashboard\.pantryExpiringMore\{"count":5\}/, '8 im Horizont, 3 gezeigt');
  const passt = markupOf(renderPantryWidget(slice(items.slice(0, 2)), '1x2'));
  assert.doesNotMatch(passt, /pantryExpiringMore/, 'ohne Überlauf keine Fussnote');
});

test('Renderer: Ton nach Dringlichkeit - abgelaufen, heute/morgen, später', () => {
  const html = markupOf(renderPantryWidget(slice([row(1, -3), row(2, -1), row(3, 0), row(4, 1), row(5, 4)]), '1x2'));
  const toene = [...html.matchAll(/pantry-widget-row__days--(\w+)/g)].map((m) => m[1]);
  assert.deepEqual(toene, ['expired', 'expired', 'now', 'now', 'soon']);
});

test('Renderer: Resttage in Worten aus den Vorrats-Texten', () => {
  const html = markupOf(renderPantryWidget(slice([row(1, -3), row(2, -1), row(3, 0), row(4, 1), row(5, 4)]), '1x2'));
  assert.match(html, /pantry\.badgeExpiredDays\{"count":3\}/);
  assert.match(html, /pantry\.badgeExpiredYesterday/);
  assert.match(html, /pantry\.badgeExpiresToday/);
  assert.match(html, /pantry\.badgeExpiresTomorrow/);
  assert.match(html, /pantry\.badgeExpiresDays\{"count":4\}/);
});

test('Renderer: Zeilen führen in den passend gefilterten Vorrat, der Kopf in den ganzen', () => {
  const html = markupOf(renderPantryWidget(slice([row(1, -1), row(2, 2)]), '1x2'));
  assert.match(html, /class="list-row pantry-widget-row"[^>]*data-route="\/pantry\?filter=expired"/);
  assert.match(html, /class="list-row pantry-widget-row"[^>]*data-route="\/pantry\?filter=soon"/);
  assert.match(html, /class="widget__link"/);
  assert.match(html, /data-route="\/pantry" class="widget__link"|href="\/pantry" data-route="\/pantry"/,
    'der Kopf-Link führt auf /pantry - mit Query liefe das Siegel auf den Slug „pantry?filter=…"');
});

test('Renderer: Name und Menge werden escaped, die Menge steht knapp', () => {
  const html = markupOf(renderPantryWidget(slice([row(1, 0, { name: '<img src=x>', quantity: 2.5, unit: 'kg' })]), '1x2'));
  assert.doesNotMatch(html, /<img src=x>/);
  assert.match(html, /&lt;img src=x&gt;/);
  // Die Einheit bekommt die Menge als count, damit sie flektiert („6 Dosen",
  // Re-Critique 2026-09-27 W2). Der t()-Stub des Loaders haengt die Parameter
  // an den Schluessel - sichtbar wird damit genau das: 2,5 geht zur Pluralwahl.
  assert.match(html, /2,5 pantry\.units\.kg\{"count":2\.5\}/);
});

test('Renderer: das Lagerort-Zeichen fällt bei unbekanntem Namen auf package zurück', () => {
  const html = markupOf(renderPantryWidget(slice([row(1, 0), row(2, 1, { location_icon: 'kein-solches-zeichen' })]), '1x2'));
  const zeichen = [...html.matchAll(/pantry-widget-row__icon" aria-hidden="true"><i data-lucide="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(zeichen, ['refrigerator', 'package'], 'ein leerer Kreis wäre die stille Fassung desselben Fehlers');
});

// --------------------------------------------------------------------------
// Der Filter-Deep-Link der Vorratsseite
// --------------------------------------------------------------------------

test('Vorratsseite: ?filter= öffnet den passenden Chip, Unbekanntes bleibt bei „Alle"', () => {
  assert.equal(pantryFilterFromSearch('?filter=expired'), 'expired');
  assert.equal(pantryFilterFromSearch('?filter=soon'), 'soon');
  assert.equal(pantryFilterFromSearch('?filter=low'), 'low');
  assert.equal(pantryFilterFromSearch('?filter=__proto__'), null);
  assert.equal(pantryFilterFromSearch(''), null);
});

// Die Zeilen der Kachel fuehren auf /pantry?filter=...: die Seite muss den Link
// beim Zeichnen lesen, sonst landet ein Tipp auf "Abgelaufen" in der ganzen Liste.
// Gemessen an der echten render() auf dem Mini-DOM, am Filterstand der Seite.
test('Vorratsseite: render() nimmt den Filter aus dem Link, ein unbekannter laesst ihn stehen', async () => {
  const { litDocument } = await import('./lit-markup.js');
  const pantry = await import('../public/pages/pantry/index.ts');
  /** @param {string} search */
  const drawWith = async (search) => {
    // The page draws with lit-html: it stands in lit's own document.
    const prevDocument = globalThis.document;
    globalThis.document = /** @type {any} */ (litDocument);
    const prevLocation = globalThis.location;
    globalThis.location = /** @type {any} */ ({ search, pathname: '/pantry' });
    const prevWindow = globalThis.window;
    globalThis.window = /** @type {any} */ ({
      ...prevWindow, lucide: undefined, location: { search, pathname: '/pantry' },
      yuvomi: { isModuleDisabled: () => false }, matchMedia: () => ({ matches: false }),
      addEventListener() {}, removeEventListener() {},
    });
    pantry.__test.state.filter = 'all';
    // Je eine Charge hinter den beiden Chips: ein Filter ohne Treffer faellt auf "Alle" zurueck.
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-06-10T10:00:00Z') });
    const prevApi = /** @type {any} */ (globalThis).__apiStub;
    /** @type {any} */ (globalThis).__apiStub = { get: async (/** @type {string} */ path) => ({ data: path === '/pantry'
      ? [['2026-06-01', 1], ['2026-06-12', 2]].map(([expires_on, id]) => ({
        id, product_id: id, name: `Milch ${id}`, quantity: 1, unit: 'l', min_quantity: null, expires_on, category: 'Sonstiges', location_id: null,
      })) : [] }) };
    try {
      await pantry.render(/** @type {any} */ (litDocument.createElement('main')));
      return pantry.__test.state.filter;
    } finally {
      mock.timers.reset();
      /** @type {any} */ (globalThis).__apiStub = prevApi;
      pantry.__test.state.items = [];
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.location = prevLocation;
    }
  };
  assert.equal(await drawWith('?filter=expired'), 'expired');
  assert.equal(await drawWith('?filter=soon'), 'soon');
  assert.equal(await drawWith('?filter=__proto__'), 'all');
  assert.equal(await drawWith(''), 'all');
});

// --------------------------------------------------------------------------
// Heute-Blatt: „Läuft heute ab" dockt am Beitrags-Vertrag an (Integration)
// --------------------------------------------------------------------------

/* Was HEUTE abläuft, ist eine Sache von heute - das Heute-Blatt nannte sie
 * nicht und sagte daneben „Danach steht heute nichts mehr an". Die Quelle
 * spricht nach denselben drei Riegeln wie jede andere (Modul an, Widget-Recht,
 * Kein-Echo gegen die Vorrats-Kachel) und hält die Coda auf. */
const { setPermissions, clearPermissions } = await import('../public/permissions.ts');

function withSheet(perms, fn) {
  const prevWindow = global.window;
  global.window = { yuvomi: { isModuleDisabled: () => false } };
  setPermissions({ admin: false, modules: {}, widgets: {}, capabilities: {}, ...perms });
  try {
    return fn();
  } finally {
    clearPermissions();
    global.window = prevWindow;
  }
}

const expiringToday = (names, todayCount = names.length) => ({
  items: [], total: todayCount, expiredCount: 0, todayCount,
  todayItems: names.map((name, i) => ({ id: i + 1, name, quantity: 1, unit: 'l' })),
});
const birthdayToday = [{ id: 9, name: 'Oma Erna', days_until: 0, kind: 'birthday' }];
const sheetRows = (model) => model.rows.filter((row) => row.kind === 'pantry');

test('Heute-Blatt: was heute abläuft, steht als eine Zeile im Blatt und hält die Coda auf', () => withSheet({}, () => {
  const model = __test.buildTodayCockpitModel(
    /** @type {OverviewData} */ ({ birthdays: birthdayToday, pantryExpiring: expiringToday(['Milch', 'Joghurt']) }), [],
  );
  const rows = sheetRows(model);
  assert.equal(rows.length, 1, `zwei Chargen von heute sind eine Zeile, erhalten: ${model.rows.map((r) => r.kind)}`);
  assert.match(rows[0].title, /Milch.*Joghurt/);
  assert.match(rows[0].sub, /pantry\.badgeExpiresToday/, 'der Text ist der der Vorratsseite (pantryExpiryPhrase(0))');
  assert.equal(rows[0].tone, 'pantry');
  assert.match(rows[0].route, /^\/pantry\?filter=soon$/, 'die Zeile öffnet den Vorrat mit dem passenden Filter');
  assert.equal(model.coda, null, 'solange heute etwas abläuft, keine Entwarnung');

  const nothing = __test.buildTodayCockpitModel(/** @type {OverviewData} */ ({ birthdays: birthdayToday, pantryExpiring: expiringToday([]) }), []);
  assert.equal(sheetRows(nothing).length, 0);
  assert.match(String(nothing.coda), /todayNothingElse/, 'Gegenprobe: ohne Ablauf fällt die Coda');
}));

test('Heute-Blatt: mehr als die gelieferten Chargen - der Rest steht als Zahl da', () => withSheet({}, () => {
  const model = __test.buildTodayCockpitModel(/** @type {OverviewData} */ ({ pantryExpiring: expiringToday(['A', 'B', 'C', 'D', 'E'], 7) }), []);
  assert.match(sheetRows(model)[0].title, /pantryExpiringMore.*"count":2/, 'todayCount ist ungedeckelt, die Liste nicht');
}));

test('Heute-Blatt: Kein-Echo gegen die Vorrats-Kachel, Rechte und Modulschalter', () => {
  const data = /** @type {OverviewData} */ ({ pantryExpiring: expiringToday(['Milch']) });
  withSheet({}, () => {
    const beside = __test.buildTodayCockpitModel(data, /** @type {(import('../public/pages/dashboard/today/cockpit-model.ts').WidgetEntry & { size: string })[]} */ ([{ id: 'pantry', visible: true, size: '1x2' }]));
    assert.equal(sheetRows(beside).length, 0, 'neben der sichtbaren Kachel keine zweite Zeile');
    const hiddenTile = __test.buildTodayCockpitModel(data, /** @type {(import('../public/pages/dashboard/today/cockpit-model.ts').WidgetEntry & { size: string })[]} */ ([{ id: 'pantry', visible: false, size: '1x2' }]));
    assert.equal(sheetRows(hiddenTile).length, 1, 'ausgeblendete Kachel: das Blatt spricht');
  });
  withSheet({ modules: { pantry: 'none' } }, () => {
    assert.equal(sheetRows(__test.buildTodayCockpitModel(data, [])).length, 0, 'ohne Vorratsrecht keine Zeile');
  });
  withSheet({ widgets: { pantry: 'none' } }, () => {
    assert.equal(sheetRows(__test.buildTodayCockpitModel(data, [])).length, 0, 'gesperrtes Widget heisst auch: keine Zeile (#467)');
  });
  const prevWindow = global.window;
  try {
    withSheet({}, () => {
      global.window = { yuvomi: { isModuleDisabled: (m) => m === 'pantry' } };
      assert.equal(sheetRows(__test.buildTodayCockpitModel(data, [])).length, 0, 'abgeschaltetes Modul spricht nicht');
    });
  } finally {
    global.window = prevWindow;
  }
  withSheet({}, () => {
    assert.equal(sheetRows(__test.buildTodayCockpitModel(/** @type {OverviewData} */ ({ pantryExpiring: null }), [])).length, 0,
      'ein Ladefehler (null) ist keine Zeile');
  });
});

test('Heute-Blatt: die Vorratszeile hat ihren Ton in Cockpit und Wand', () => withSheet({}, () => {
  // Der Ton der Zeile ist der des Vorrats: im Blatt und an der Wand zeichnet die
  // Zeile ihre Klasse, und die Klasse loest zum Familienton kitchen auf.
  const data = /** @type {OverviewData} */ ({ pantryExpiring: expiringToday(['Milch']) });
  const html = markupOf(__test.renderTodayCockpit(data, []));
  const css = sheet('dashboard.css');
  const pantryTone = css.resolve('var(--module-pantry)');
  const [card] = select(parseHtml(html), '.today-cockpit-card[data-route="/pantry?filter=soon"]');
  assert.ok(card, 'die Vorratszeile steht im Blatt');
  assert.equal(css.value(card, '--today-card-accent'), pantryTone, 'Cockpit');
  const [wallRow] = select(parseHtml(markupOf(__test.renderWallSurface(data, null, {}))), '.wall-row');
  assert.ok(wallRow, 'die Vorratszeile steht an der Wand');
  assert.equal(css.value(wallRow, '--wall-row-accent'), pantryTone, 'Wand');
  assert.notEqual(pantryTone, css.resolve('var(--module-dashboard)'), 'Reichweite: nicht der Ton der Uebersicht');
}));
