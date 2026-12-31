/**
 * Test: Modul-Register-Parität Client ↔ Server
 * Zweck: Mehrere Client-Listen spiegeln serverseitig gepflegte Modul-Register.
 *        Jede trägt einen Kommentar „muss zu server/… passen" - und dieser
 *        Kommentar war bislang die einzige Durchsetzung. Beim Einbau des
 *        Vorrats-Moduls (#596) war der Server lückenlos verdrahtet, während
 *        ALLE sechs Client-Zwillinge durchrutschten: nicht vergebbare API-Scopes,
 *        ein nicht greifendes Nav-Gate, ein Modul außerhalb der Küchen-Gruppe,
 *        ein fehlender Akzentpunkt und ein offline ungestyltes Stylesheet.
 *
 *        Dieser Guard prüft die Spiegelung mechanisch statt kommentarisch.
 *        Er ist bewusst als Mengen-Vergleich formuliert: ein neues Modul fällt
 *        dadurch beim ersten Testlauf auf, egal welche Liste vergessen wurde.
 * Ausführen: npm run test:module-registry-parity
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPrecachedSource } from './dist-build.js';
import { apiStub, hooks, settle, withStage } from './overview-harness/stage.js';
import { pageEntries, routerSource } from './page-files.js';
import { readFileSync } from './read-source.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

const { MODULE_KEYS } = await import('../server/scopes.js');
const { PERMISSION_MODULES, PERMISSION_WIDGETS, permissionCatalog } = await import('../server/authorize/index.ts');
const { WIDGET_IDS } = await import('../public/utils/dashboard-widgets.ts');
const { widgetLabel } = await import('../public/pages/dashboard/widgets.ts');
const { KITCHEN_CHILD_IDS, KITCHEN_CHILD_LABEL_KEYS } = await import('../public/shell/module-order.ts');
const { TOGGLEABLE_MODULES, normalizeMobileNavOrder } = await import('../server/settings/values.ts');
const { MODULE_ICON } = await import('../public/nav-icons.ts');
const { canAccessNavModule, clearPermissions, setPermissions } = await import('../public/permissions.ts');

/**
 * Zeichnet ein Einstellungsblatt mit diesen Antworten der API und gibt `read` den Behaelter.
 * @template T
 * @param {(container: any) => Promise<void>} render
 * @param {(path: string) => unknown} get
 * @param {(container: import('./fake-dom.js').FakeElement) => T} read
 */
const drawnSheet = (render, get, read) => withStage({}, async ({ doc }) => {
  const container = doc.createElement('div');
  doc.body.append(container);
  hooks.__apiStub = apiStub({ get }).stub;
  try {
    await render(container);
    await settle();
    return read(container);
  } finally { delete hooks.__apiStub; }
});

// --------------------------------------------------------------------------
// Scopes: die API-Token-Oberfläche muss jeden scopebaren Modulschlüssel kennen
// --------------------------------------------------------------------------
test('admin-api.ts bietet jeden Scope-Modulschluessel an, auch wenn der Katalog fehlt', async () => {
  const { render } = await import('../public/settings/pages/admin-api.ts');
  // Der Katalog des Servers ersetzt die eigene Liste; faellt er aus, gilt sie.
  const client = await drawnSheet(render, (path) => {
    if (path === '/permissions/catalog') throw new Error('offline');
    return { data: [] };
  }, (container) => container.querySelectorAll('select[data-scope-module]').map((el) => String(el.getAttribute('data-scope-module'))));

  assert.deepEqual(MODULE_KEYS.filter((key) => !client.includes(key)), [], 'Scopes ohne UI: diese Module lassen sich nicht an ein Token vergeben');
  assert.deepEqual(client.filter((key) => !MODULE_KEYS.includes(key)), [], 'UI bietet Scopes an, die der Server nicht kennt');
});

// --------------------------------------------------------------------------
// Nav-Gate: jede navId eines gateable Moduls braucht ihre Zuordnung im Client
// --------------------------------------------------------------------------
test('jede navId aus PERMISSION_MODULES ist zu, sobald ihr Modul auf "none" steht - und nur dann', () => {
  // canAccessNavModule() gibt fuer unbekannte Keys `true` zurueck - ein fehlender
  // Eintrag sperrt also nichts, sondern zeigt das Modul trotz Recht "none".
  const keys = PERMISSION_MODULES.map((m) => m.key);
  try {
    for (const { key, navIds } of PERMISSION_MODULES) {
      setPermissions({ modules: { [key]: 'none' } });
      assert.deepEqual(navIds.filter(canAccessNavModule), [], `${key}: bleibt trotz Recht "none" sichtbar`);
      setPermissions({ modules: Object.fromEntries(keys.map((other) => [other, other === key ? 'read' : 'none'])) });
      assert.deepEqual(navIds.filter((id) => !canAccessNavModule(id)), [], `${key}: haengt am Recht eines anderen Moduls`);
    }
  } finally { clearPermissions(); }
});

test('admin-permissions.ts zeichnet jedes Permissions-Modul in seinem eigenen Ton', async () => {
  const { render } = await import('../public/settings/pages/admin-permissions.ts');
  const modules = PERMISSION_MODULES.map(({ key }) => ({ key, widgets: [] }));
  const none = Object.fromEntries(modules.map(({ key }) => [key, 'none']));
  const dots = await drawnSheet(render, (path) => (path === '/permissions/catalog'
    ? { data: { roles: ['parent'], members: [], modules, widgets: [], capabilities: [] } }
    : { data: { modules: none, widgets: {}, capabilities: {} } }), (container) => container.querySelectorAll('.perm-summary__dot').map((el) => String(el.getAttribute('style'))));

  assert.equal(dots.length, modules.length, 'je abweichendem Modul ein Punkt');
  assert.deepEqual(dots.map((style, i) => `${modules[i].key} ${style}`), modules.map(({ key }) => `${key} background:var(--module-${key})`), 'Module ohne eigenen Akzentpunkt in der Rechte-Verwaltung');
});

// --------------------------------------------------------------------------
// Dashboard-Widgets: im Raster, sperrbar in den Rechten, benannt im Rechteblatt
// --------------------------------------------------------------------------
// Fehlt ein Widget in den Rechten, kann ein Admin es als einziges nicht sperren;
// fehlt es im Rechteblatt, steht in seiner Zeile der rohe Slug (aus test-permissions).
const EMPTY_RIGHTS = () => ({ data: { modules: {}, widgets: {}, capabilities: {} } });

test('jedes Dashboard-Widget ist sperrbar und im Rechteblatt benannt', async () => {
  assert.deepEqual([...WIDGET_IDS].sort(), PERMISSION_WIDGETS.map((w) => w.id).sort(), 'WIDGET_IDS (utils/dashboard-widgets.ts) und PERMISSION_WIDGETS (server/authorize/catalog.ts)');
  const { render } = await import('../public/settings/pages/admin-permissions.ts');
  const catalog = { ...permissionCatalog(), roles: ['parent'], members: [] };
  const names = await drawnSheet(render, (path) => (path === '/permissions/catalog' ? { data: catalog } : EMPTY_RIGHTS()),
    (container) => Object.fromEntries(container.querySelectorAll('select[data-group^="widget:"]').map((el) => [String(el.getAttribute('data-group')).slice('widget:'.length), String(el.getAttribute('aria-label'))])));
  assert.deepEqual(Object.keys(names).sort(), [...WIDGET_IDS].sort(), 'je Widget eine Zeile');
  // t() liefert hier den Schluessel; ohne Eintrag bleibt der Slug selbst stehen.
  assert.deepEqual(Object.keys(names).filter((id) => !/^\w+(\.\w+)+$/.test(names[id])), [], 'Widgets, deren Zeile nur den Slug zeigt');
  assert.equal(names.pantry, widgetLabel('pantry'), 'die Vorratskachel heisst im Rechteblatt wie im Dashboard');
});

test('das Widget eines Fremdmoduls heisst im Rechteblatt, wie das Modul es uebersetzt', async () => {
  // Der Name steht unter der Modul-Id, dem Teil VOR dem Doppelpunkt der Widget-Id.
  const { render } = await import('../public/settings/pages/admin-permissions.ts');
  const catalog = {
    roles: ['parent'], members: [], capabilities: [],
    modules: [{ key: 'ext:demo-ext', label: 'Demo' }],
    widgets: [{ id: 'demo-ext:summary', module: 'ext:demo-ext', labelKey: 'widget.summary', label: 'Summary' }],
  };
  // extension-i18n.ts nimmt die echte i18n (relativer Import), nicht den Stub des Loaders.
  const { clearExtensionLocaleBundles, setExtensionLocaleBundles } = await import('../public/utils/extension-i18n.ts');
  setExtensionLocaleBundles('demo-ext', { defaultLocale: 'en', trees: { en: { widget: { summary: 'Uebersicht' } } } });
  try {
    const name = await drawnSheet(render, (path) => (path === '/permissions/catalog' ? { data: catalog } : EMPTY_RIGHTS()),
      (container) => container.querySelector('select[data-group="widget:demo-ext:summary"]')?.getAttribute('aria-label'));
    assert.equal(name, 'Uebersicht');
  } finally { clearExtensionLocaleBundles('demo-ext'); }
});

test('eine Wahl fuer ein Fremdmodul schickt seinen ganzen Schluessel (#1009)', async () => {
  // Der Schluessel traegt selbst einen Doppelpunkt: `module:ext:demo-ext`,
  // `widget:demo-ext:summary`. Am zweiten abgeschnitten wies der Server ihn ab.
  const { render } = await import('../public/settings/pages/admin-permissions.ts');
  const catalog = {
    roles: ['parent'], members: [], capabilities: [],
    modules: [{ key: 'ext:demo-ext', label: 'Demo' }],
    widgets: [{ id: 'demo-ext:summary', module: 'ext:demo-ext', label: 'Uebersicht' }],
  };
  /** @type {any[]} */
  const sent = [];
  await withStage({}, async ({ doc }) => {
    const container = doc.createElement('div');
    doc.body.append(container);
    hooks.__apiStub = apiStub({
      get: (path) => (path === '/permissions/catalog' ? { data: catalog } : EMPTY_RIGHTS()),
      put: (path, body) => { sent.push([path, body]); return { data: {} }; },
    }).stub;
    try {
      await render(/** @type {any} */ (container));
      await settle();
      for (const [group, value] of [['widget:demo-ext:summary', 'none'], ['module:ext:demo-ext', 'read']]) {
        const select = container.querySelector(`select[data-group="${group}"]`);
        assert.ok(select, `${group} hat eine Zeile`);
        select.value = value;
        select.dispatchEvent({ type: 'change', bubbles: true });
        await settle();
      }
    } finally { delete hooks.__apiStub; }
  });
  assert.deepEqual(sent, [
    ['/permissions/role/parent', { modules: {}, widgets: { 'demo-ext:summary': 'none' }, capabilities: {} }],
    ['/permissions/role/parent', { modules: { 'ext:demo-ext': 'read' }, widgets: { 'demo-ext:summary': 'none' }, capabilities: {} }],
  ]);
});

// --------------------------------------------------------------------------
// Küchen-Gruppe: drei Listen müssen sich gemeinsam bewegen
// --------------------------------------------------------------------------
test('die drei Kitchen-Child-Listen tragen dieselben IDs', () => {
  // Seit dem Umzug des Haushalts-Schalters (Critique 2026-08-16) lesen ZWEI
  // Blaetter dieselben Kuechen-Kinder; die Listen wohnen deshalb im geteilten
  // shell/module-order.ts statt in einem der beiden. Seit R1 (Phase 4) geladen statt
  // gelesen: die Datei hat keine Importe und laeuft durch die Typ-Entfernung von Node.
  const labels = Object.keys(KITCHEN_CHILD_LABEL_KEYS);

  // Fehlt eine ID in den Labels, rendert der Nav-Editor `t(undefined)`.
  assert.deepEqual(labels, [...KITCHEN_CHILD_IDS], 'KITCHEN_CHILD_LABEL_KEYS weicht ab');

  // DIE DRITTE LISTE IST UMGEZOGEN, NICHT ENTFALLEN. Hier stand
  // `KITCHEN_CHILD_ICONS` aus derselben Datei; seit 2026-08-17 steht jedes
  // Modulzeichen in `MODULE_ICON` (nav-icons.js), weil dieselbe Zuordnung
  // vorher an fuenf Stellen stand und auseinandergelaufen war. Die Zusicherung
  // bleibt Wort fuer Wort dieselbe - fehlt eine ID, rendert die Zeile ein
  // `data-lucide="undefined"` und damit gar nichts.
  const fehlend = KITCHEN_CHILD_IDS.filter((id) => !MODULE_ICON[id]);
  assert.deepEqual(fehlend, [], 'Kitchen-Kind ohne Zeichen in MODULE_ICON');
});

test('server KITCHEN_NAV_IDS enthält jedes Kitchen-Kind des Clients', () => {
  // KITCHEN_NAV_IDS (server/settings/values.ts, seit Phase 2, C3) ist nicht
  // exportiert: gefragt wird die Funktion, die es anwendet. Ein Kitchen-Kind
  // in der mobilen Leiste wird zu 'kitchen' - fehlt es in der Menge (oder im
  // Muster davor), kommt etwas anderes heraus.
  const missing = KITCHEN_CHILD_IDS.filter((id) => normalizeMobileNavOrder([id]).join() !== 'kitchen');
  assert.deepEqual(missing, [], 'Kitchen-Kind fehlt in der serverseitigen Nav-Validierung');
});

// --------------------------------------------------------------------------
// Service Worker: jedes Modul mit eigenem Stylesheet gehört in die App-Shell,
// sonst rendert die Seite offline unformatiert
// --------------------------------------------------------------------------
// Seit dem Build (Phase 1a, Abschnitt D) schreibt Vite die Precache-Liste in
// dist/sw.js; gefragt wird das Artefakt, nicht mehr eine Hand-Liste.

test('der gebaute Worker cacht das Stylesheet jedes Kitchen-Moduls', () => {
  for (const id of KITCHEN_CHILD_IDS) {
    assert.ok(
      isPrecachedSource(`/styles/${id}.css`),
      `/styles/${id}.css fehlt im Precache - die Seite rendert offline ungestylt`
    );
  }
});

test('der gebaute Worker cacht die Seite jedes Kitchen-Moduls', () => {
  // Der Einstieg, den der Router laedt: `<id>.js` oder seit Phase 4 `<id>/index.ts`.
  const entries = pageEntries();
  for (const id of KITCHEN_CHILD_IDS) {
    const entry = entries.find((file) => file === `${id}.js` || file === `${id}/index.ts`);
    assert.ok(entry, `${id}: keine Seite unter public/pages/`);
    assert.ok(isPrecachedSource(`/pages/${entry}`), `/pages/${entry} liegt in keinem precachten Chunk`);
  }
});

// --------------------------------------------------------------------------
// Toggle-Register: was der Nav-Editor als Kitchen-Kind führt, muss auch
// abschaltbar sein - sonst hat die Gruppe ein Kind ohne Schalter
// --------------------------------------------------------------------------
test('TOGGLEABLE_MODULES enthält jedes Kitchen-Kind', () => {
  const missing = KITCHEN_CHILD_IDS.filter((id) => !TOGGLEABLE_MODULES.includes(id));
  assert.deepEqual(missing, [], 'Kitchen-Kind ohne Abschalt-Möglichkeit');
});

// --------------------------------------------------------------------------
// Die kanonische Modulliste: README.md
//
// CLAUDE.md nennt die Tabelle in README.md die kanonische Modulliste, und
// genau dort stand ein neu gebautes Modul zuletzt nicht drin. Aufgefallen ist
// es niemandem: `test:readme-consistency` prueft die README gegen sich selbst
// und gegen die Homepage - fehlt ein Modul auf BEIDEN Flaechen, ist das
// konsistent. Kein Test hat die ausgelieferten Module je gegen die Tabelle
// gehalten.
//
// Die Zuordnung unten ist KEIN Ausnahmeverzeichnis, sondern eine Uebersetzung:
// die Ueberschriften weichen bewusst von den Schluesseln ab (`notes` und
// `contacts` teilen sich eine Zeile). Ein Schluessel ohne Eintrag laesst den
// Test fallen - eine Allowlist wuerde ihn durchwinken.
//
// Geprueft wird die englische README; dass die deutsche dieselbe Struktur
// traegt, haelt `test:readme-consistency` fest.
// --------------------------------------------------------------------------
const README_HEADINGS = {
  tasks: 'Tasks',
  shopping: 'Shopping',
  meals: 'Meals',
  pantry: 'Pantry',
  inventory: 'Inventory',
  calendar: 'Calendar',
  notes: 'Notes &amp; Contacts',
  contacts: 'Notes &amp; Contacts',
  schedule: 'Schedule',
  budget: 'Budget',
  documents: 'Documents',
  health: 'Health',
  rewards: 'Rewards',
  housekeeping: 'Housekeeping',
  waste: 'Waste collection',
};

/** Die fett gesetzten Ueberschriften der Modultabelle, in Dokumentreihenfolge. */
function readmeModuleHeadings(md) {
  return [...md.matchAll(/^\|\s\*\*([^*]+)\*\*\s\|/gm)].map((m) => m[1].trim());
}

test('jedes rechteverwaltete Modul hat eine Zeile in der README-Modultabelle', () => {
  const headings = readmeModuleHeadings(read('../README.md'));
  assert.ok(headings.length >= 15, `nur ${headings.length} Tabellenzeilen gefunden - der Leser greift nicht mehr`);

  const unmapped = PERMISSION_MODULES.map((m) => m.key).filter((key) => !(key in README_HEADINGS));
  assert.deepEqual(unmapped, [], 'Modul ohne Zuordnung zu einer README-Ueberschrift - Zuordnung ergaenzen, nicht den Test lockern');

  const missing = PERMISSION_MODULES
    .map((m) => README_HEADINGS[m.key])
    .filter((heading) => !headings.includes(heading));
  assert.deepEqual([...new Set(missing)], [], 'Modul fehlt in der kanonischen Modulliste (README.md)');
});

// Gegenprobe zur Ableitung: liest der Test die Tabelle ueberhaupt, oder
// verglich er eine leere Liste mit einer leeren?
test('der README-Leser findet die Tabelle wirklich', () => {
  const headings = readmeModuleHeadings('| Module | In one line |\n|---|---|\n| **Foo** | Bar. |\n| **Baz** | Qux. |\n');
  assert.deepEqual(headings, ['Foo', 'Baz']);
  assert.deepEqual(readmeModuleHeadings('kein Markup'), []);
});

// --------------------------------------------------------------------------
// Die Navigation: was rechteverwaltet ist, muss auch erreichbar sein
//
// `navItems()` in public/router.ts speist Seitenleiste, Mobil-Navigation UND
// den Modulkatalog. Ein Modul, das dort herausfaellt, ist nur noch ueber die
// direkt eingetippte Adresse zu erreichen - die Route bleibt ja registriert,
// deshalb faellt es auch keinem Routing-Test auf. Genau das passierte beim
// Rebase eines Feature-Branches: die `rewards`-Zeile verschwand still.
// --------------------------------------------------------------------------

/** Die `module:`-Schluessel aus dem Rueckgabe-Array von navItems(). */
function navModuleKeys(source) {
  const start = source.indexOf('function navItems(');
  assert.notEqual(start, -1, 'navItems() nicht gefunden');
  const end = source.indexOf('\n}', start);
  assert.notEqual(end, -1, 'Ende von navItems() nicht gefunden');
  return [...source.slice(start, end).matchAll(/module:\s*'([a-z-]+)'/g)].map((m) => m[1]);
}

test('jedes rechteverwaltete Modul hat einen Eintrag in navItems()', () => {
  const keys = navModuleKeys(routerSource());
  assert.ok(keys.length >= 15, `nur ${keys.length} Nav-Eintraege gefunden - der Leser greift nicht mehr`);

  const missing = PERMISSION_MODULES.map((m) => m.key).filter((key) => !keys.includes(key));
  assert.deepEqual(missing, [],
    'Modul ohne Nav-Eintrag: die Route bleibt registriert, aber Seitenleiste, Mobilnavigation und Katalog verlieren es');
});

// Gegenprobe zur Ableitung: liest der Test die Funktion ueberhaupt aus?
test('der navItems-Leser findet die Eintraege wirklich', () => {
  const fake = "function navItems({ x } = {}) {\n  return [\n    { path: '/a', module: 'alpha' },\n    { path: '/b', module: 'beta' },\n  ];\n}\n";
  assert.deepEqual(navModuleKeys(fake), ['alpha', 'beta']);
});
