/**
 * Tests: unbekannte Adresse (#1607)
 *
 * Bis dahin fiel ein Pfad ohne Route (`/settings/xyz`) in `navigate()` still
 * auf die Uebersicht zurueck: die Adresse blieb stehen, der Titel hiess
 * "App-Name · App-Name". Jetzt fuehrt er auf den naechsten bekannten Vorfahren,
 * die tote Adresse verlaesst die History, und ein Hinweis sagt es einmal.
 *
 * Drei Schichten, jede laeuft als Programm: die Entscheidung
 * (`public/utils/unknown-route.ts`), `navigate()` selbst mit aufzeichnenden
 * Stellvertretern (test/router-navigate-harness.js) - gemessen wird, wo eine
 * Navigation ENDET -, und die echte Shell (`renderAppShell`, `renderPage`) in
 * einem Baum aus test/fake-dom.js.
 *
 * Ausfuehren: npm run test:unknown-route
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { FakeDocument } from './fake-dom.js';
import { createNavigateHarness, HARNESS_ROUTES } from './router-navigate-harness.js';
import { settle as settleShell, withStage } from './overview-harness/stage.js';
import { useLivePublic } from './live-public-loader.js';

useLivePublic();

const load = () => import('../public/utils/unknown-route.ts');

const KNOWN = [
  '/login', '/setup', '/pair', '/', '/tasks', '/budget', '/health', '/health/vitals',
  '/settings', '/settings/appearance', '/schedule', '/m/garden',
];

// ─── Die Entscheidung ───────────────────────────────────────────────────────

test('unbekannter Pfad unter einer Sektion fuehrt auf die Sektion', async () => {
  const { unknownPathDetour } = await load();
  assert.deepEqual(unknownPathDetour('/settings/xyz', { known: KNOWN }), { target: '/settings', notify: true });
  assert.deepEqual(unknownPathDetour('/settings/appearance/xyz', { known: KNOWN }), { target: '/settings/appearance', notify: true });
  assert.deepEqual(unknownPathDetour('/health/xyz/abc', { known: KNOWN }), { target: '/health', notify: true });
  assert.deepEqual(unknownPathDetour('/tasks/42', { known: KNOWN }), { target: '/tasks', notify: true });
});

test('unbekannter Pfad ohne bekannten Vorfahren fuehrt auf die Uebersicht', async () => {
  const { unknownPathDetour } = await load();
  assert.deepEqual(unknownPathDetour('/xyz', { known: KNOWN }), { target: '/', notify: true });
  assert.deepEqual(unknownPathDetour('/xyz/abc', { known: KNOWN }), { target: '/', notify: true });
  // Gross-/Kleinschreibung zaehlt wie im Router: `/Settings` ist keine Route.
  assert.deepEqual(unknownPathDetour('/Settings', { known: KNOWN }), { target: '/', notify: true });
});

test('bekannte Routen bleiben unberuehrt, auch die Uebersicht selbst', async () => {
  const { unknownPathDetour } = await load();
  for (const path of KNOWN) {
    assert.equal(unknownPathDetour(path, { known: KNOWN }), null, path);
  }
  // Query und Hash machen eine bekannte Route nicht unbekannt.
  assert.equal(unknownPathDetour('/budget?tab=budget', { known: KNOWN }), null);
  assert.equal(unknownPathDetour('/tasks#x', { known: KNOWN }), null);
});

test('Query und Hash des unbekannten Pfads reisen nicht mit', async () => {
  const { unknownPathDetour } = await load();
  assert.deepEqual(unknownPathDetour('/settings/xyz?view=domains&open=3', { known: KNOWN }), { target: '/settings', notify: true });
  assert.deepEqual(unknownPathDetour('/xyz#frag', { known: KNOWN }), { target: '/', notify: true });
  assert.deepEqual(unknownPathDetour('/xyz?a=1#frag', { known: KNOWN }), { target: '/', notify: true });
});

test('nur ein Schraegstrich zu viel: richtige Seite, kein Hinweis', async () => {
  const { unknownPathDetour } = await load();
  assert.deepEqual(unknownPathDetour('/settings/', { known: KNOWN }), { target: '/settings', notify: false });
  assert.deepEqual(unknownPathDetour('/tasks//', { known: KNOWN }), { target: '/tasks', notify: false });
  // Ein unbekanntes Blatt mit Schraegstrich bleibt unbekannt.
  assert.deepEqual(unknownPathDetour('/settings/xyz/', { known: KNOWN }), { target: '/settings', notify: true });
});

test('Erweiterungsrouten: eine nicht geladene oder abgeschaltete Modulroute gilt nicht als unbekannt', async () => {
  const { unknownPathDetour } = await load();
  // Die Modulliste ist (noch) leer oder nennt das Modul nicht als aktiv.
  const withoutModules = KNOWN.filter((path) => !path.startsWith('/m/'));
  assert.equal(unknownPathDetour('/m/garden', { known: withoutModules }), null);
  assert.equal(unknownPathDetour('/m/garden/beds', { known: withoutModules }), null);
  assert.equal(unknownPathDetour('/m', { known: withoutModules }), null);
  assert.equal(unknownPathDetour('/m/', { known: withoutModules }), null);
  // Registriert und aktiv: die Route selbst ist bekannt, ein Pfad darunter
  // fuehrt auf sie.
  assert.equal(unknownPathDetour('/m/garden', { known: KNOWN }), null);
  assert.deepEqual(unknownPathDetour('/m/garden/beds', { known: KNOWN }), { target: '/m/garden', notify: true });
  // `/mx` ist kein Erweiterungspfad.
  assert.deepEqual(unknownPathDetour('/mx', { known: KNOWN }), { target: '/', notify: true });
});

test('Pfade, die der Server beantwortet, werden nicht umgeleitet', async () => {
  const { unknownPathDetour } = await load();
  for (const path of [
    // Unterbaeume, die server/index.js ganz bedient (`app.use`).
    '/api/v1/tasks', '/api', '/api/typo', '/mcp', '/mcp/sse',
    '/oauth/authorize', '/oauth', '/.well-known/openid-configuration', '/.well-known',
    // `/docs` gibt es am Server nur genau so (mit und ohne Schraegstrich).
    '/docs', '/docs/',
    // Dateien ausserhalb jeder App-Route: Feeds, Shell, Statisches.
    '/feed/calendar/abc.ics', '/openapi.json', '/sw.js', '/index.html', '/manifest.webmanifest',
    '/styles/tokens.css', '/locales/de.json', '/icons/icon-192.png',
  ]) {
    assert.equal(unknownPathDetour(path, { known: KNOWN }), null, path);
  }
  // Nur das ERSTE Segment entscheidet: `/apiary` ist kein Serverpfad.
  assert.deepEqual(unknownPathDetour('/apiary', { known: KNOWN }), { target: '/', notify: true });
  assert.deepEqual(unknownPathDetour('/tasks/api', { known: KNOWN }), { target: '/tasks', notify: true });
});

test('die Ausnahmen reichen nicht weiter als der Server (Review #1638)', async () => {
  const { unknownPathDetour } = await load();
  // Unter `/docs` bedient der Server nichts: `/docs/typo` bekommt die Shell.
  assert.deepEqual(unknownPathDetour('/docs/typo', { known: KNOWN }), { target: '/', notify: true });
  // Ein Feed ohne Datei ist keiner.
  assert.deepEqual(unknownPathDetour('/feed/calendar', { known: KNOWN }), { target: '/', notify: true });
  // Ein Punkt macht einen Pfad UNTER einer App-Route nicht zur Datei.
  assert.deepEqual(unknownPathDetour('/settings/missing.js', { known: KNOWN }), { target: '/settings', notify: true });
  assert.deepEqual(unknownPathDetour('/tasks/v1.2', { known: KNOWN }), { target: '/tasks', notify: true });
  // Auch unter einer Route, die gerade kein Landeplatz ist.
  const landable = KNOWN.filter((path) => path !== '/budget');
  assert.deepEqual(unknownPathDetour('/budget/report.pdf', { known: KNOWN, landable }), { target: '/', notify: true });
});

test('ein nicht erreichbarer Vorfahr wird uebersprungen', async () => {
  const { unknownPathDetour } = await load();
  // Budget ist abgeschaltet oder fuer dieses Mitglied gesperrt: der Umweg
  // endet nicht auf einer Seite, von der der Modul-Guard gleich wieder wegfuehrt.
  const landable = KNOWN.filter((path) => path !== '/budget');
  assert.deepEqual(unknownPathDetour('/budget/xyz', { known: KNOWN, landable }), { target: '/', notify: true });
  // Die abgeschaltete Route SELBST ist bekannt und bleibt dem Modul-Guard.
  assert.equal(unknownPathDetour('/budget', { known: KNOWN, landable }), null);
});

test('kein Pfad, kein Urteil', async () => {
  const { unknownPathDetour } = await load();
  for (const path of [undefined, null, '', 'tasks', 42, {}]) {
    assert.equal(unknownPathDetour(path, { known: KNOWN }), null, String(path));
  }
});

// ─── Ohne Sitzung: nur oeffentliche Vorfahren (#1640) ───────────────────────

const OPEN = ['/login', '/setup', '/pair'];
const OPEN_LANDABLE = ['/pair'];

test('ohne Sitzung fuehrt ein unbekannter Pfad unter einer oeffentlichen Seite auf sie', async () => {
  const { publicPathDetour } = await load();
  const routes = { known: KNOWN, open: OPEN, landable: OPEN_LANDABLE };
  assert.deepEqual(publicPathDetour('/pair/extra', routes), { target: '/pair', notify: true });
  assert.deepEqual(publicPathDetour('/pair/a/b?code=1#x', routes), { target: '/pair', notify: true });
  // Nur ein Schraegstrich zu viel: dieselbe Seite, kein Hinweis - auch die Anmeldung.
  assert.deepEqual(publicPathDetour('/pair/', routes), { target: '/pair', notify: false });
  assert.deepEqual(publicPathDetour('/login/', routes), { target: '/login', notify: false });
  // Eine bekannte Adresse braucht keinen Umweg.
  assert.equal(publicPathDetour('/pair', routes), null);
});

test('ohne Sitzung bleibt alles andere unbeurteilt, bis die Anmeldung steht', async () => {
  const { publicPathDetour } = await load();
  const routes = { known: KNOWN, open: OPEN, landable: OPEN_LANDABLE };
  // Der Vorfahr verlangt eine Sitzung: erst hinter dem Auth-Guard.
  assert.equal(publicPathDetour('/settings/xyz', routes), null);
  assert.equal(publicPathDetour('/settings/', routes), null);
  // Kein bekannter Vorfahr: die Uebersicht verlangt eine Sitzung.
  assert.equal(publicPathDetour('/xyz', routes), null);
  // Anmeldung und Einrichtung sind kein Landeplatz - der Pfad bleibt offen.
  assert.equal(publicPathDetour('/login/extra', routes), null);
  assert.equal(publicPathDetour('/setup/extra', routes), null);
  // Erweiterungsrouten kommen erst mit der Anmeldung.
  const withoutModules = KNOWN.filter((path) => !path.startsWith('/m/'));
  assert.equal(publicPathDetour('/m/garden/beds', { known: withoutModules, open: OPEN, landable: OPEN_LANDABLE }), null);
  // Was der Server beantwortet, bleibt unberuehrt wie mit Sitzung.
  assert.equal(publicPathDetour('/api/v1/tasks', routes), null);
  // Ein Landeplatz, der nicht oeffentlich ist, zaehlt nicht.
  assert.equal(publicPathDetour('/tasks/42', { known: KNOWN, open: OPEN, landable: KNOWN }), null);
});

// ─── Adresse und Pfad nach dem Umweg ────────────────────────────────────────

test('echt unbekannt: Query und Hash fallen weg, in Pfad und Adresse', async () => {
  const { unknownPathDetour, detourPaths } = await load();
  const location = { search: '?view=domains', hash: '#frag' };
  for (const pushState of [true, false]) {
    const path = '/settings/xyz?view=domains#frag';
    assert.deepEqual(
      detourPaths(unknownPathDetour(path, { known: KNOWN }), path, { pushState, location }),
      { path: '/settings', address: '/settings' },
    );
  }
});

test('nur ein Schraegstrich zu viel: Query und Hash bleiben (Review #1638)', async () => {
  const { unknownPathDetour, detourPaths } = await load();
  // Kaltstart und Zurueck/Vor: navigate() bekommt nur `location.pathname`,
  // die Parameter stehen in der Adresszeile - und die Seite liest sie dort.
  for (const [search, hash] of [['?view=domain&domain=calendar', ''], ['?sync_ok', ''], ['?sync_error=google', '#top'], ['', '']]) {
    const path = '/settings/';
    assert.deepEqual(
      detourPaths(unknownPathDetour(path, { known: KNOWN }), path, { pushState: false, location: { search, hash } }),
      { path: '/settings', address: `/settings${search}${hash}` },
      search + hash,
    );
  }
  // Wechsel innerhalb der App: die Parameter stehen im uebergebenen Pfad, die
  // Adresszeile gehoert noch der Seite davor.
  const inApp = '/settings/?view=domain&domain=calendar#x';
  assert.deepEqual(
    detourPaths(unknownPathDetour(inApp, { known: KNOWN }), inApp, { pushState: true, location: { search: '?tab=budget', hash: '' } }),
    { path: '/settings?view=domain&domain=calendar', address: '/settings?view=domain&domain=calendar#x' },
  );
});

// ─── navigate() als Programm (#1640) ────────────────────────────────────────
// Das echte navigate() mit den Stellvertretern aus router-navigate-harness.js.
// Gemessen wird, was aussen ankommt: welche Seite gezeichnet wird, was in der
// History steht, ob der Hinweis eine Flaeche fand.

const MEMBER = { id: 1, access_scope: 'full' };
const GUEST = { id: 2, access_scope: 'split_guest' };
const settle = () => new Promise((resolve) => { setTimeout(resolve, 10); });

/**
 * Die echte Shell einer angemeldeten Sitzung auf `/`.
 * @param {{ globals?: Record<string, unknown>, media?: Record<string, string> }} options
 * @param {(page: { doc: FakeDocument, navigated: string[] }) => Promise<void>} fn
 */
async function withShell({ globals = {}, media = {} }, fn) {
  await withStage({
    media: { ...media },
    globals: {
      Element: class {}, HTMLElement: class {}, customElements: { define() {}, get() {} },
      fetch: async () => ({ ok: true, status: 200, headers: { get: () => null, has: () => false }, json: async () => ({}) }),
      ...globals,
    },
  }, async ({ doc }) => {
    /** @type {any} */ (doc).cookie = '';
    // Wie im Browser traegt `className` eines SVG-Elements seinen Wert in `baseVal`.
    const createNS = doc.createElementNS.bind(doc);
    doc.createElementNS = (ns, tag) => {
      const el = createNS(ns, tag);
      Object.defineProperty(el, 'className', { value: { get baseVal() { return el.getAttribute('class') ?? ''; }, set baseVal(v) { el.setAttribute('class', v); } } });
      return el;
    };
    /** @type {string[]} */
    const navigated = [];
    const { registerNavigation } = await import('../public/shell/navigation.ts');
    const { registerRouterPorts } = await import('../public/shell/router/ports.ts');
    const { routerState } = await import('../public/shell/router/state.ts');
    const { navItems } = await import('../public/shell/router/nav-items.ts');
    const { updateNav, rebuildNavigation } = await import('../public/shell/router/nav-update.ts');
    const { renderAppShell } = await import('../public/shell/router/app-shell.ts');
    const { setPermissions } = await import('../public/permissions.ts');
    routerState.currentUser = { id: 1, role: 'admin', access_scope: 'household' };
    setPermissions({ admin: true, modules: {} });
    registerNavigation(/** @type {any} */ ({ navigate: async (/** @type {string} */ path) => { navigated.push(path); } }));
    registerRouterPorts(/** @type {any} */ ({
      navItems, updateNav, rebuildNavigation, renderAppShell, buildMoreSheetBody: () => [], initSearch: () => null, syncSidebarAccount() {}, syncSidebarTools() {}, endPage() {},
      renderError: (/** @type {unknown} */ _host, /** @type {unknown} */ err) => { throw err; },
    }));
    const app = doc.createElement('div');
    app.id = 'app';
    doc.body.append(app);
    renderAppShell(/** @type {any} */ (app));
    await fn({ doc, navigated });
    await settleShell();
  });
}

test('die Routen des Helfers tragen dieselbe Anmeldepflicht wie die Tabelle des Routers', async () => {
  await withShell({}, async () => {
    const { allRoutes } = await import('../public/shell/router/routes.ts');
    const real = new Map(allRoutes().map((r) => [r.path, r.requiresAuth]));
    for (const { path, requiresAuth } of HARNESS_ROUTES.filter((r) => r.path !== '/settings/appearance')) assert.equal(real.get(path), requiresAuth, path);
  });
});

test('bricht der Verlassen-Schutz ab, bleibt alles, wie es war: keine Seite, keine Adresse, kein Hinweis', async () => {
  const stay = createNavigateHarness({ user: MEMBER, leaveGuard: async () => false });
  stay.setShell(true);
  Object.assign(stay.env, { currentPath: '/tasks' });
  await stay.navigate('/settings/xyz');
  assert.deepEqual(stay.log.leaveAsked, ['/settings'], 'gefragt wird einmal, nach dem Ziel statt nach der toten Adresse');
  assert.deepEqual([stay.log.rendered, stay.log.history, stay.log.toasts], [[], [], []]);
  assert.equal(stay.env.isNavigating, false);

  // Ein Zurueck hat die Adresse schon gewechselt: sie gehoert wieder der Seite, die bleibt.
  await stay.navigate('/settings/xyz', false);
  assert.deepEqual([stay.log.rendered, stay.log.history, stay.log.toasts], [[], [['push', '/tasks']], []]);
});

test('solange die Praeferenzen fehlen, faellt der Umweg erst hinter dem Verlassen-Schutz', async () => {
  // Ohne sie ist nicht bekannt, welche Module und Erweiterungen es gibt.
  const { navigate, log } = createNavigateHarness({ user: MEMBER, preferencesLoaded: false, leaveGuard: async () => true });
  await navigate('/settings/xyz');
  assert.deepEqual(log.leaveAsked, ['/settings/xyz']);
  assert.deepEqual(log.rendered, ['/settings']);
});

test('Zurueck auf eine tote Adresse ersetzt ihren Eintrag, ein Wechsel in der App legt einen mit Query und Hash an', async () => {
  const back = createNavigateHarness({ user: MEMBER, location: { search: '?view=domain', hash: '#x' } });
  await back.navigate('/settings/', false);
  assert.deepEqual(back.log.history, [['replace', '/settings?view=domain#x']]);
  assert.deepEqual(back.log.toasts, [], 'ein Schraegstrich zu viel ist keine unbekannte Adresse');

  const inApp = createNavigateHarness({ user: MEMBER, location: { pathname: '/tasks' } });
  await inApp.navigate('/settings/?view=domain#x');
  assert.deepEqual(inApp.log.history, [['push', '/settings?view=domain#x']]);
});

test('auch die weiche Navigation innerhalb einer Seite sagt, dass die Adresse unbekannt war', async () => {
  const { navigate, log, env, setShell } = createNavigateHarness({ user: MEMBER });
  setShell(true);
  /** @type {string[]} */
  const updated = [];
  Object.assign(env, { currentPath: '/settings/appearance', _renderedModuleName: 'settings', _renderedModule: { update: (/** @type {{ path: string }} */ a) => { updated.push(a.path); return true; } } });
  await navigate('/settings/xyz');
  assert.deepEqual(updated, ['/settings']);
  assert.deepEqual(log.rendered, []);
  assert.deepEqual(log.toasts, [{ message: 'common.unknownAddress', shown: true }]);
});

test('Kaltstart auf einer Erweiterung: sie ist erst nach der Anmeldung bekannt und wird dann gezeichnet, ein Pfad darunter fuehrt auf sie', async () => {
  for (const { address, history } of [{ address: '/m/garden', history: [] }, { address: '/m/garden/beds', history: [['replace', '/m/garden']] }]) {
    const routes = [...HARNESS_ROUTES];
    const { navigate, log, env } = createNavigateHarness({
      routes,
      me: async () => { routes.push({ path: '/m/garden', requiresAuth: true, module: 'third-party-garden' }); return { user: MEMBER }; },
    });
    await navigate(address, false);
    assert.deepEqual(log.rendered, ['/m/garden'], address);
    assert.deepEqual(log.history, history, address);
    assert.equal(env.currentPath, '/m/garden');
    assert.equal(log.toasts.length, history.length, address);
  }
});

test('ohne Sitzung: /pair/extra endet auf /pair, nicht auf der Anmeldung (#1640)', async () => {
  for (const [dead, landing] of [['/pair/extra', '/pair'], ['/join/extra', '/join'], ['/pair/a/b', '/pair']]) {
    const { navigate, log, env } = createNavigateHarness();
    await navigate(dead, false);
    await settle();
    assert.deepEqual(log.rendered, [landing], dead);
    // Kaltstart: die tote Adresse ist der laufende Eintrag und wird ersetzt.
    assert.deepEqual(log.history, [['replace', landing]], dead);
    assert.equal(log.authCalls, 0, 'eine oeffentliche Seite fragt nicht nach der Sitzung');
    assert.equal(env.isNavigating, false);
  }
});

test('ohne Sitzung: ein unbekannter Pfad unter einer geschuetzten Seite endet weiter auf der Anmeldung', async () => {
  for (const dead of ['/settings/xyz', '/xyz', '/login/extra', '/m/garden/beds']) {
    const { navigate, log } = createNavigateHarness();
    await navigate(dead, false);
    await settle();
    assert.deepEqual(log.rendered, ['/login'], dead);
    assert.equal(log.toasts.length, 0, dead);
  }
});

test('Kaltstart mit Sitzung: der Umweg faellt erst hinter dem Auth-Guard', async () => {
  const { navigate, log } = createNavigateHarness({ sessionUser: MEMBER });
  await navigate('/settings/xyz', false);
  assert.deepEqual(log.rendered, ['/settings']);
  assert.deepEqual(log.history, [['replace', '/settings']]);
  assert.deepEqual(log.toasts, [{ message: 'common.unknownAddress', shown: true }]);
  // Auch hier fuehrt der oeffentliche Vorfahr direkt ans Ziel.
  const open = createNavigateHarness({ sessionUser: MEMBER });
  await open.navigate('/pair/extra', false);
  assert.deepEqual(open.log.rendered, ['/pair']);
});

test('laufende Sitzung: oeffentliche Seiten bleiben Landeplatz, Anmeldung und gesperrte Module nicht', async () => {
  const open = createNavigateHarness({ user: MEMBER });
  await open.navigate('/pair/extra');
  assert.deepEqual(open.log.rendered, ['/pair']);
  assert.deepEqual(open.log.history, [['push', '/pair']]);

  const login = createNavigateHarness({ user: MEMBER });
  await login.navigate('/login/extra');
  assert.deepEqual(login.log.rendered, ['/']);

  const locked = createNavigateHarness({ user: MEMBER, canAccess: (module) => module !== 'budget' });
  await locked.navigate('/budget/xyz');
  assert.deepEqual(locked.log.rendered, ['/']);

  const disabled = createNavigateHarness({ user: MEMBER, disabledModules: ['tasks'] });
  await disabled.navigate('/tasks/42');
  assert.deepEqual(disabled.log.rendered, ['/']);
});

test('laufende Sitzung: eine Sperre bis zum Ende, der Verlassen-Schutz fragt einmal nach dem Ziel', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { navigate, log, env, setShell } = createNavigateHarness({
    user: MEMBER,
    leaveGuard: async () => true,
    onRender: () => held,
  });
  setShell(true);
  const running = navigate('/settings/xyz');
  await settle();
  assert.equal(env.isNavigating, true, 'die Sperre haelt, solange das Ziel laedt');
  release();
  await running;
  assert.deepEqual(log.rendered, ['/settings']);
  assert.deepEqual(log.leaveAsked, ['/settings']);
  assert.deepEqual(log.history, [['push', '/settings']]);
  assert.deepEqual(log.toasts, [{ message: 'common.unknownAddress', shown: true }]);
});

/*
 * DIESELBE ADRESSE IST KEIN NEUER SCHRITT (R20, Re-Critique 2026-10-17 a1 P2-1).
 * Ein Doppeltipp oder der Tipp auf den aktiven Tab legte einen zweiten Eintrag
 * mit derselben Adresse an: Zurueck tat danach sichtbar nichts.
 */
test('laufende Sitzung: dieselbe Adresse ersetzt den Eintrag, eine andere Query legt einen an', async () => {
  const same = createNavigateHarness({ user: MEMBER, location: { pathname: '/tasks', search: '' } });
  await same.navigate('/tasks');
  assert.deepEqual(same.log.history, [['replace', '/tasks']]);

  const query = createNavigateHarness({ user: MEMBER, location: { pathname: '/tasks', search: '?open=3' } });
  await query.navigate('/tasks');
  assert.deepEqual(query.log.history, [['push', '/tasks']], 'von ?open=3 zurueck auf die Liste ist ein echter Schritt');

  const other = createNavigateHarness({ user: MEMBER, location: { pathname: '/', search: '' } });
  await other.navigate('/tasks');
  assert.deepEqual(other.log.history, [['push', '/tasks']]);
});

// R20 (Re-Critique 2026-10-17 a6 P3, Heap-Snapshot): `abort()` ohne Grund legt je
// Abbruch eine AbortError-Ausnahme an, deren Stapel die laufende Navigation samt
// altem Seitenbaum festhielt - Module tragen ihr letztes Signal in einer
// Variablen. Nach 44 Wechseln hielt die Uebersicht 52.522 Knoten (live 1.130).
test('ein Seitenabbruch traegt einen festen Grund statt einer neuen Ausnahme mit Stapel', async () => {
  // Die Seiten legen ihr Signal und ihre Huelle ab, wie ein Modul mit einer Modulvariablen.
  /** @type {{ signal: AbortSignal, root: import('./fake-dom.js').FakeElement }[]} */
  const visits = [];
  await withShell({ globals: { __visits: visits } }, async ({ doc }) => {
    const { renderPage, endPage } = await import('../public/shell/router/render-page.ts');
    const page = (/** @type {string} */ name) => /** @type {any} */ ({
      path: `/${name}`, module: null, requiresAuth: true,
      page: `data:text/javascript,export const render = (root, { signal }) => { globalThis.__visits.push({ signal, root }); root.insertAdjacentHTML('beforeend', '<p>${name}</p>'); };`,
    });
    const main = /** @type {import('./fake-dom.js').FakeElement} */ (doc.querySelector('#main-content'));
    await renderPage(page('eins'));
    assert.equal(main.textContent.trim(), 'eins');
    assert.equal(visits[0].signal.aborted, false);
    const overtaken = new AbortController();
    await renderPage(page('zwei'), '/eins', 0, { signal: overtaken.signal });
    assert.equal(main.textContent.trim(), 'zwei');
    assert.equal(visits[0].root.children.length, 0, 'wer die alte Seite noch haelt, haelt nur ihre leere Huelle');
    overtaken.abort();
    await renderPage(page('drei'), '/zwei');
    endPage();
    const reasons = visits.map((v) => v.signal.reason);
    assert.equal(reasons.length, 3);
    assert.ok(reasons.every((r) => r === reasons[0]), 'Wechsel, ueberholte Navigation und endPage() geben denselben Grund');
    assert.equal(reasons[0]?.name, 'AbortError', 'wer err.name prueft, sieht keinen Unterschied');
  });
});

test('auch eine ueberholte Navigation bricht mit einem festen Grund ab', async () => {
  const { navigate, env, setShell } = createNavigateHarness({ user: MEMBER });
  setShell(true);
  /** @type {AbortSignal[]} */
  const signals = [];
  for (const next of ['/tasks', '/budget']) {
    Object.assign(env, { currentPath: '/settings', _renderedModuleName: 'settings', _renderedModule: { update: (/** @type {{ signal: AbortSignal }} */ a) => { signals.push(a.signal); return new Promise(() => {}); } } });
    navigate('/settings/appearance');
    await settle();
    await navigate(next);
  }
  assert.equal(signals.length, 2);
  assert.ok(signals[0].reason === signals[1].reason, 'jeder Abbruch legt eine neue Ausnahme an');
  assert.equal(signals[0].reason.name, 'AbortError');
});

test('der Tausch-Rueckruf der View Transition haelt den alten Kopf nicht fest', async () => {
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc');
  await withStage({}, async ({ doc }) => {
    const { swapPage, canViewTransition } = await import('../public/utils/view-transition.ts');
    /** @type {(() => Promise<void>)[]} */
    const kept = [];
    Object.assign(doc, { startViewTransition: (/** @type {() => Promise<void>} */ update) => {
      kept.push(update);
      const done = update();
      return { ready: Promise.resolve(), finished: done, updateCallbackDone: done, skipTransition() {} };
    } });
    assert.ok(canViewTransition(), 'Reichweite: der Tausch laeuft durch eine View Transition');
    /** @type {{ style: Record<string, string> } | null} */
    let toolbar = { style: {} };
    const old = new WeakRef(toolbar);
    const content = { querySelector: () => toolbar };
    await swapPage(() => { assert.equal(toolbar?.style.viewTransitionName, '', 'der alte Kopf gibt seinen Namen vor dem Tausch ab'); toolbar = null; }, { content, from: '/tasks' });
    for (let i = 0; i < 5 && old.deref(); i += 1) { await settle(); gc(); }
    assert.equal(kept.length, 1);
    assert.ok(!old.deref(), 'der alte Kopf haengt am Rueckruf und mit ihm der alte Baum');
  });
});

test('isCurrentAddress: Pfad und Query zaehlen, der Hash nicht', async () => {
  const { isCurrentAddress } = await import('../public/utils/router-navigate.ts');
  assert.equal(isCurrentAddress('/tasks', { pathname: '/tasks', search: '' }), true);
  assert.equal(isCurrentAddress('/tasks#x', { pathname: '/tasks', search: '' }), true);
  assert.equal(isCurrentAddress('/tasks?open=3', { pathname: '/tasks', search: '?open=3' }), true);
  assert.equal(isCurrentAddress('/tasks', { pathname: '/tasks', search: '?open=3' }), false);
  assert.equal(isCurrentAddress('/settings', { pathname: '/settings/appearance', search: '' }), false);
  assert.equal(isCurrentAddress(undefined, { pathname: '/' }), false);
  assert.equal(isCurrentAddress('/', {}), false);
});

/**
 * Die Leiste als Baum: ein Container, dessen Eintraege der Neuaufbau ersetzt, daneben eine
 * Seite, deren Zeile ebenfalls `data-route` traegt und selbst antwortet.
 * @param {string} open die offene Adresse
 * @param {{ rebuildDuringClick?: boolean }} [opts] der Neuaufbau laeuft, bevor die Verdrahtung den Klick sieht
 */
async function navStage(open, { rebuildDuringClick = false } = {}) {
  const { wireNavLinks } = await import('../public/shell/nav-links.ts');
  const doc = new FakeDocument();
  doc.body.insertAdjacentHTML('beforeend', '<nav class="nav-sidebar"></nav><main><a href="/tasks" data-route="/tasks" id="row"><span>Aufgabe</span></a></main>');
  const nav = /** @type {import('./fake-dom.js').FakeElement} */ (doc.body.querySelector('nav'));
  /** @type {string[]} */
  const log = [];
  const build = () => {
    nav.replaceChildren();
    nav.insertAdjacentHTML('beforeend', '<a href="/tasks" data-route="/tasks"><span>Aufgaben</span></a>'
      + '<a href="/settings" data-route="/settings" data-nav-href="/settings?view=domains"><span>Einstellungen</span></a>');
  };
  build();
  if (rebuildDuringClick) nav.addEventListener('click', build);
  wireNavLinks(/** @type {any} */ ([nav, null]), {
    isOpen: (target) => target === open, toTop: () => log.push('nach oben'), navigate: (target) => log.push(`zu ${target}`),
  });
  /** @param {string} selector */
  const press = (selector) => {
    const el = doc.body.querySelector(selector);
    assert.ok(el, `${selector} ist gezeichnet`);
    const event = { type: 'click', bubbles: true, cancelable: true };
    log.length = 0;
    press.prevented = !el.dispatchEvent(event);
    return [...log];
  };
  /** Hat jemand den Klick uebernommen? Sonst folgt der Browser dem Link. */
  press.prevented = false;
  return { build, press };
}

test('der Eintrag der offenen Seite fuehrt nach oben, jeder andere navigiert - auch nach einem Neuaufbau der Leiste', async () => {
  const { build, press } = await navStage('/tasks');
  for (const rebuilds of [0, 1, 2]) {
    assert.deepEqual(press('nav [data-route="/tasks"] span'), ['nach oben'], `${rebuilds} Neuaufbauten: die offene Seite laedt nicht neu`);
    assert.deepEqual(press('nav [data-route="/settings"] span'), ['zu /settings?view=domains'], `${rebuilds} Neuaufbauten: ein Klick, eine Navigation`);
    build();
  }
});

test('ein Eintrag, den ein Neuaufbau mitten im Klick ersetzt, fuehrt trotzdem ans Ziel, ohne dass der Browser dem Link folgt', async () => {
  const { press } = await navStage('/', { rebuildDuringClick: true });
  assert.deepEqual(press('nav [data-route="/settings"] span'), ['zu /settings?view=domains']);
  assert.equal(press.prevented, true, 'sonst laedt der Browser die App neu');
});

test('eine Zeile im Seiteninhalt mit data-route gehoert der Seite, nicht der Leiste', async () => {
  const { build, press } = await navStage('/');
  assert.deepEqual(press('#row span'), []);
  build();
  assert.deepEqual(press('#row span'), [], 'auch nicht nach einem Neuaufbau');
});

test('in der Shell fuehrt der offene Eintrag nach oben, auch nach einem Neuaufbau, und Zeilen der Seite bekommen keinen Klick', async () => {
  for (const [motion, behavior] of [['no-preference', 'smooth'], ['reduce', 'auto']]) {
    await withShell({ media: { 'prefers-reduced-motion': motion } }, async ({ doc, navigated }) => {
      const { rebuildNavigation, updateNav } = await import('../public/shell/router/nav-update.ts');
      const main = /** @type {import('./fake-dom.js').FakeElement} */ (doc.querySelector('#main-content'));
      main.insertAdjacentHTML('beforeend', '<a href="/notes" data-route="/notes" id="row"><span>Notiz</span></a>');
      /** @type {unknown[]} */
      const scrolls = [];
      Object.assign(main, { scrollTop: 400, scrollTo: (/** @type {unknown} */ to) => { scrolls.push(to); } });
      const press = (/** @type {string} */ selector) => {
        const el = doc.querySelector(selector);
        assert.ok(el, `${selector} ist gezeichnet`);
        navigated.length = 0; scrolls.length = 0;
        el.dispatchEvent({ type: 'click', bubbles: true, cancelable: true });
      };
      for (const rebuilds of [0, 1, 2]) {
        for (const bar of ['.nav-sidebar', '.nav-bottom']) {
          press(`${bar} [data-route="/"]`);
          assert.deepEqual([navigated, scrolls], [[], [{ top: 0, behavior }]], `${bar}, ${rebuilds} Neuaufbauten`);
          press(`${bar} [data-route="/tasks"]`);
          assert.deepEqual([navigated, scrolls], [['/tasks'], []], `${bar}, ${rebuilds} Neuaufbauten`);
        }
        press('#row span');
        assert.deepEqual([navigated, scrolls], [[], []], 'die Zeile gehoert der Seite');
        rebuildNavigation();
        updateNav('/');
      }
    });
  }
});

/*
 * DER LETZTE TIPP GEWINNT (Critique R19, Nachlese 1b). Bis hierher verwarf
 * navigate() einen zweiten Klick, solange die erste Navigation lud - dieser
 * Test hielt das als "ein zweiter Klick startet keine zweite Navigation" fest.
 * Im Browser hiess das: wer waehrend des Ladens ein anderes Ziel antippte,
 * blieb auf dem ersten (1 von 24 schnellen Doppeltipps). Jetzt wartet der
 * neue Wunsch, das ueberholte Ziel rendert nach seinem Laden nichts mehr, und
 * sein History-Eintrag gehoert dem neuen Ziel. Weiter EINE Sperre zur Zeit:
 * gerendert wird nie zweimal nebeneinander.
 */
test('laufende Sitzung: der letzte Tipp gewinnt - das ueberholte Ziel rendert nicht', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { navigate, log, env, setShell } = createNavigateHarness({
    user: MEMBER,
    leaveGuard: async () => true,
    onRender: (route) => (route.path === '/settings' ? held : undefined),
  });
  setShell(true);
  const first = navigate('/settings/xyz');
  await settle();
  assert.equal(env.isNavigating, true);
  const second = navigate('/budget');
  const third = navigate('/tasks');
  await settle();
  assert.deepEqual(log.rendered, [], 'waehrend das erste Ziel laedt, rendert nichts daneben');
  release();
  await first;
  await third;
  await second; // ersetzt vom dritten - es loest auf, ohne zu navigieren
  await settle();
  assert.deepEqual(log.rendered, ['/tasks'], 'gerendert wird nur das Ziel des letzten Tipps');
  assert.deepEqual(log.leaveAsked, ['/settings', '/tasks'], 'das ersetzte /budget fragt nie');
  assert.deepEqual(log.history, [['push', '/settings'], ['replace', '/tasks']],
    'Zurueck fuehrt nicht auf eine Seite, die nie zu sehen war');
  assert.deepEqual(log.toasts, [], 'das ueberholte Ziel meldet seine Adresse nicht');
  assert.equal(env.currentPath, '/tasks');
  assert.equal(env.isNavigating, false);
});

/*
 * Review #2049: ueberholt wird auch NACH dem Tausch. Hat swap() das render()
 * des ersten Ziels schon gestartet, wartete renderPage() trotzdem darauf - und
 * Seiten wie der Kalender rufen ihr erstes api.get() ohne Signal. Ein
 * haengender Abruf hielt den neueren Tipp unbegrenzt auf. Jetzt endet das
 * Warten mit dem Abbruch.
 */
const within = (promise, ms, label) => Promise.race([
  promise.then(() => 'fertig'),
  new Promise((resolve) => { setTimeout(() => resolve(`${label}: haengt`), ms); }),
]);

test('laufende Sitzung: ein render(), das nie fertig wird, haelt den neueren Tipp nicht auf', async () => {
  const never = new Promise(() => {});
  const { navigate, log, env, setShell } = createNavigateHarness({
    user: MEMBER,
    onPageRender: (route) => (route.path === '/budget' ? never : undefined),
  });
  setShell(true);
  const first = navigate('/budget');
  await settle();
  assert.deepEqual(log.swapped, ['/budget'], 'die erste Seite ist getauscht, ihr render() laeuft');
  assert.equal(env.isNavigating, true);
  const second = navigate('/tasks');
  assert.equal(await within(second, 500, 'zweiter Tipp'), 'fertig', 'der zweite Tipp kommt an');
  assert.equal(await within(first, 50, 'erste Navigation'), 'fertig');
  assert.deepEqual(log.swapped, ['/budget', '/tasks']);
  assert.deepEqual(log.rendered, ['/tasks'], 'das ueberholte Ziel gilt nicht als fertig gerendert');
  assert.equal(env.currentPath, '/tasks');
  assert.equal(env.isNavigating, false);
  // Die erste Seite stand schon - ihr Eintrag bleibt, der zweite kommt dazu.
  assert.deepEqual(log.history, [['push', '/budget'], ['push', '/tasks']]);
});

/*
 * Review #2049, Runde 2: dasselbe fuer die WEICHE Navigation. Ein Reiter im
 * Schichtplan oder ein Einstellungsblatt laeuft ueber `update()` des schon
 * gezeichneten Moduls statt ueber renderPage() - und dort wartete der Router
 * blank. Schedules update() wartet auf activateView() und das auf einen
 * Abruf ohne Signal: ein haengender hielt den naechsten Tipp unbegrenzt auf.
 */
test('laufende Sitzung: ein weiches update(), das nie fertig wird, haelt den neueren Tipp nicht auf', async () => {
  const never = new Promise(() => {});
  const calls = [];
  const { navigate, log, env, setShell } = createNavigateHarness({ user: MEMBER });
  setShell(true);
  env.currentPath = '/settings';
  env._renderedModuleName = 'settings';
  env._renderedModule = {
    update: (args) => { calls.push(args); return never; },
  };
  const first = navigate('/settings/appearance');
  await settle();
  assert.equal(calls.length, 1, 'die weiche Navigation ruft update()');
  assert.equal(env.isNavigating, true);
  const second = navigate('/tasks');
  assert.equal(await within(second, 500, 'zweiter Tipp'), 'fertig', 'der zweite Tipp kommt an');
  assert.equal(await within(first, 50, 'erste Navigation'), 'fertig');
  assert.ok(calls[0].signal instanceof AbortSignal, 'update() bekommt das Signal der Navigation');
  assert.equal(calls[0].signal.aborted, true, 'das ueberholte update() erfaehrt den Abbruch');
  assert.deepEqual(log.rendered, ['/tasks']);
  assert.equal(env.currentPath, '/tasks');
  assert.equal(env.isNavigating, false);
});

test('laufende Sitzung: ein ueberholtes update() faellt danach nicht aufs volle Rendern zurueck', async () => {
  let finish;
  const late = new Promise((resolve) => { finish = resolve; });
  const { navigate, log, env, setShell } = createNavigateHarness({ user: MEMBER });
  setShell(true);
  env.currentPath = '/settings';
  env._renderedModuleName = 'settings';
  env._renderedModule = { update: () => late };
  const first = navigate('/settings/appearance');
  await settle();
  assert.equal(await within(navigate('/tasks'), 500, 'zweiter Tipp'), 'fertig');
  assert.equal(await within(first, 50, 'erste Navigation'), 'fertig');
  // Kommt die Antwort spaet mit false (volles Rendern noetig), zeichnet die
  // ueberholte Navigation trotzdem nichts mehr ueber die neue Seite.
  finish(false);
  await settle();
  assert.deepEqual(log.rendered, ['/tasks'], 'ein spaetes false rendert die alte Route nicht nach');
  assert.equal(env.currentPath, '/tasks');
});

test('unlessAborted: endet mit dem Abbruch, gibt sonst Wert und Fehler weiter', async () => {
  const { unlessAborted } = await import('../public/utils/router-navigate.ts');
  assert.equal(await unlessAborted(Promise.resolve(1), null), true, 'ohne Signal: wie await');
  assert.equal(await unlessAborted(Promise.resolve(1), new AbortController().signal), true);
  await assert.rejects(unlessAborted(Promise.reject(new Error('kaputt')), new AbortController().signal), /kaputt/,
    'ein Fehler vor dem Abbruch bleibt ein Fehler (renderPage zeigt ihn)');
  const run = new AbortController();
  const waiting = unlessAborted(new Promise(() => {}), run.signal);
  run.abort();
  assert.equal(await within(waiting, 200, 'Abbruch'), 'fertig');
  assert.equal(await waiting, false, 'abgebrochen heisst false');
  // Ein Fehler NACH dem Abbruch (die Seite bricht ihr Laden ab) wird verschluckt.
  const late = new AbortController();
  let fail;
  const failing = unlessAborted(new Promise((_r, reject) => { fail = reject; }), late.signal);
  late.abort();
  fail(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  assert.equal(await failing, false);
  const done = new AbortController();
  done.abort();
  assert.equal(await unlessAborted(new Promise(() => {}), done.signal), false, 'schon abgebrochen');
});

test('ein Sitzungsende geht dem wartenden Tipp vor', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { navigate, log, env } = createNavigateHarness({ user: MEMBER, onRender: (route) => (route.path === '/budget' ? held : undefined) });
  const first = navigate('/budget');
  await settle();
  navigate('/tasks');
  env._pendingLoginRedirect = true;
  env.currentUser = null;
  release();
  await first;
  await settle();
  assert.ok(!log.rendered.includes('/tasks'), 'nach dem Sitzungsende rendert der wartende Tipp nicht');
  assert.equal(log.rendered.at(-1), '/login');
});

test('Kaltstart als Gast: der Hinweis erscheint erst, wenn die Flaeche steht (#1640)', async () => {
  // `/settings/xyz` fuehrt auf `/settings`, die Gast-Weiche weiter auf `/budget`.
  // Lief die Weiche ueber ein zweites navigate(), kam der Hinweis vor dessen
  // Rendern - ohne Shell gibt es keine Toast-Flaeche, und er ging verloren.
  const { navigate, log } = createNavigateHarness({ sessionUser: GUEST });
  await navigate('/settings/xyz', false);
  await settle();
  assert.deepEqual(log.rendered, ['/budget']);
  assert.deepEqual(log.toasts, [{ message: 'common.unknownAddress', shown: true }]);
  assert.deepEqual(log.history.at(-1), ['replace', '/budget']);
});

test('Kaltstart: der Direktlink auf ein abgeschaltetes Modul endet auf der Uebersicht', async () => {
  // Der Modul-Guard vor dem Auth-Guard laeuft beim Kaltstart, bevor die
  // Praeferenzen geladen sind: die Menge der abgeschalteten Module ist da noch
  // leer. Der Guard dahinter pruefte nur das Recht - das Modul wurde gezeichnet,
  // fuer Mitglieder wie fuer Gaeste.
  for (const [who, sessionUser] of [['Mitglied', MEMBER], ['Gast', GUEST]]) {
    for (const [path, module] of [['/budget', 'budget'], ['/tasks', 'tasks']]) {
      // Der Gast wird von '/tasks' ohnehin auf sein Budget geschickt.
      if (who === 'Gast' && path === '/tasks') continue;
      const { navigate, log, env } = createNavigateHarness({ sessionUser, disabledModules: [module] });
      await navigate(path, false);
      await settle();
      assert.deepEqual(log.rendered, ['/'], `${who} ${path}`);
      // Dieselbe Navigation, eine Sperre; die Adresse des abgeschalteten Moduls
      // bleibt nicht als Eintrag stehen, in den Zurueck wieder hineinfuehrte.
      assert.deepEqual(log.history, [['replace', '/']], `${who} ${path}`);
      assert.equal(env.isNavigating, false, `${who} ${path}`);
    }
  }
  // Ein unbekannter Pfad unter dem abgeschalteten Modul: Uebersicht, mit Hinweis.
  const below = createNavigateHarness({ sessionUser: MEMBER, disabledModules: ['tasks'] });
  await below.navigate('/tasks/42', false);
  await settle();
  assert.deepEqual(below.log.rendered, ['/']);
  assert.deepEqual(below.log.toasts, [{ message: 'common.unknownAddress', shown: true }]);
});

test('Kaltstart: der Direktlink auf ein gesperrtes Modul endet weiter auf der Uebersicht', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const { navigate, log, env } = createNavigateHarness({
    sessionUser: MEMBER,
    canAccess: (module) => module !== 'budget',
    onRender: () => held,
  });
  const running = navigate('/budget', false);
  await settle();
  assert.equal(env.isNavigating, true, 'die Sperre ist frei, waehrend die Uebersicht noch laedt');
  release();
  await running;
  await settle();
  assert.deepEqual(log.rendered, ['/']);
  assert.deepEqual(log.history, [['replace', '/']]);
});

test('ein eingeschaltetes Modul bleibt beim Kaltstart erreichbar', async () => {
  const { navigate, log } = createNavigateHarness({ sessionUser: MEMBER, disabledModules: ['tasks'] });
  await navigate('/budget', false);
  await settle();
  assert.deepEqual(log.rendered, ['/budget']);
  assert.deepEqual(log.history, []);
});

// ─── renderPage(): ueberholt beim Laden und nach dem Tausch ─────────────────

/**
 * `renderPage()` in der echten Shell. Ein Blatt laedt erst mit `loadStyles()`.
 * @param {(page: { main: import('./fake-dom.js').FakeElement, sheets: () => string[], loadStyles: () => void, show: (name: string, opts?: { signal?: AbortSignal, body?: string }) => Promise<unknown>, log: string[] }) => Promise<void>} fn
 */
async function withPages(fn) {
  /** @type {string[]} */
  const log = [];
  await withShell({ globals: { __log: log } }, async ({ doc }) => {
    const { renderPage } = await import('../public/shell/router/render-page.ts');
    const { loadPageStyle } = await import('../public/shell/router/page-style.ts');
    const links = () => doc.head.querySelectorAll('link').filter((l) => /** @type {any} */ (l).rel === 'stylesheet');
    const sheets = () => links().map((l) => String(/** @type {any} */ (l).href).split('/').pop() ?? '');
    let previous = /** @type {string | null} */ (null);
    await fn({
      main: /** @type {import('./fake-dom.js').FakeElement} */ (doc.querySelector('#main-content')), sheets, log,
      loadStyles: () => { for (const l of links()) /** @type {any} */ (l).onload?.(); },
      show: (name, { signal, body = '' } = {}) => {
        const done = renderPage(/** @type {any} */ ({
          path: `/${name}`, module: null, requiresAuth: true, style: `/styles/${name}.css`,
          page: `data:text/javascript,export const render = async (root) => { globalThis.__log.push('${name}'); root.textContent = '${name}'; ${body} };`,
        }), previous, 0, { signal: signal ?? null });
        previous = `/${name}`;
        return done;
      },
    });
    // Das Blatt der letzten Seite gehoert diesem Dokument, nicht dem naechsten Fall.
    loadPageStyle(null, '/styles/leer.css').ready.catch(() => {});
  });
}

test('renderPage: ein Ziel, das beim Laden ueberholt wird, rendert nie, und sein Blatt geht wieder', async () => {
  await withPages(async ({ main, sheets, loadStyles, show, log }) => {
    const first = show('eins');
    await settle();
    assert.deepEqual(log, [], 'die Seite wartet auf ihr Blatt');
    loadStyles();
    await first;
    assert.deepEqual([main.textContent, sheets()], ['eins', ['eins.css']]);

    const run = new AbortController();
    const overtaken = show('zwei', { signal: run.signal });
    await settle();
    run.abort();
    // Das Blatt hat nie geantwortet: gewartet wird nur bis zum Abbruch.
    assert.equal(await within(overtaken, 500, 'ueberholtes Ziel'), 'fertig');
    assert.equal(await overtaken, false, 'nichts gezeichnet');
    assert.deepEqual([main.textContent, sheets(), log], ['eins', ['eins.css'], ['eins']]);

    // Das alte Blatt gilt weiter: dieselbe Seite noch einmal laedt keines, das naechste raeumt es ab.
    assert.equal(await within(show('eins'), 500, 'stehendes Blatt'), 'fertig');
    const next = show('drei');
    await settle();
    loadStyles();
    await next;
    assert.deepEqual([main.textContent, sheets()], ['drei', ['drei.css']]);
  });
});

test('renderPage: nach dem Tausch ueberholt kehrt es zurueck, ohne auf die Daten der Seite zu warten', async () => {
  await withPages(async ({ main, loadStyles, show }) => {
    const { routerState } = await import('../public/shell/router/state.ts');
    const run = new AbortController();
    const first = show('haengt', { signal: run.signal, body: 'await new Promise(() => {});' });
    await settle();
    loadStyles();
    await settle();
    assert.equal(main.textContent, 'haengt');
    run.abort();
    assert.equal(await within(first, 500, 'haengendes render()'), 'fertig');
    assert.equal(await first, true, 'die Seite steht, ihr Eintrag bleibt');
    assert.equal(routerState._renderedModule, null, 'sie gilt nicht als fertig');
  });
});

// Der letzte Fall der Datei: das Dokument ist danach aufgegeben, und das gilt fuer den Prozess.
test('renderPage: meldet sich waehrend des Ladens ein anderes Konto an, zeichnet das alte Dokument nichts mehr', async () => {
  await withPages(async ({ main, loadStyles, show, log, sheets }) => {
    const { accountDocument } = await import('../public/shell/router/account-document.ts');
    let reloads = 0;
    Object.assign(location, { reload: () => { reloads += 1; } });
    assert.equal(accountDocument.claim({ id: 1 }, '/'), true);
    const late = show('spaet');
    await settle();
    assert.equal(accountDocument.claim({ id: 2 }, '/'), false);
    loadStyles();
    assert.equal(await late, false);
    assert.deepEqual([log, main.textContent.includes('spaet'), sheets()], [[], false, []]);
    assert.equal(reloads, 1, 'das neue Konto bekommt ein neues Dokument');
  });
});
