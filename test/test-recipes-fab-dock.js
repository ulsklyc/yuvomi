/**
 * Modul: Test - der "Neues Rezept"-Knopf bleibt nach dem Andocken sichtbar und im DOM.
 * Zweck: Auf dem Desktop dockt der Router den Page-FAB in den Aktions-Slot des
 *        Modulkopfs (`dockFabIntoToolbar()` in shell/router/fab-dock.ts: der ERSTE
 *        `.page-toolbar__actions` unter #main-content). Auf der Rezepte-Seite war
 *        dieser Slot zugleich der Container des Quellenfilters - und der wird
 *        per `hidden` geschaltet und per `replaceChildren()` neu befuellt.
 *        Zwei Folgen, beide am Verhalten gemessen:
 *          1. ohne gespiegeltes Rezept steht der Knopf in einem `hidden`-Container
 *             (auf main nur zufaellig sichtbar, weil `.page-toolbar__actions
 *             { display: flex }` das UA-`[hidden]` schlug);
 *          2. mit gespiegelten Rezepten wirft `renderSourceFilter()` ihn aus dem
 *             DOM, und kein spaeterer Router-Schritt holt ihn zurueck.
 *
 *        GEMESSEN WIRD DAS PROGRAMM, NICHT EIN NACHBAU. Die Seite laeuft durch ihr
 *        echtes `render()` (Browser-Loader), und das Andocken durch die echten
 *        Funktionen aus shell/router/fab-dock.ts - sie werden aus dem Quelltext geschnitten und
 *        ausgefuehrt, in derselben Reihenfolge wie `renderPage()`: einmal nach dem
 *        synchronen Teil von `render()`, einmal nach dessen Ende. Ein Nachbau des
 *        Andockens wuerde weiter gruen melden, wenn der Router seinen Slot anders
 *        waehlt.
 *
 *        Das DOM ist ein Doppel (kein jsdom, siehe test/mini-dom.js): Elemente,
 *        Attribute samt `hidden`/`id`/`class`/`data-*`, `insertAdjacentHTML` mit
 *        echtem Parsen, und Selektoren aus Tag, id, Klasse, Attribut, `:not()`,
 *        Nachfahren- und Kind-Kombinator. Was es nicht kann, wirft - ein
 *        Selektor, der still nichts findet, waere hier ein gruener Test ueber
 *        nichts.
 * Ausfuehren: npm run test:hidden-cascade (zusammen mit test-hidden-cascade.js)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import { eachRule } from './css-rules.js';
import { sheet, token, elementOf, PHONE, DESKTOP } from './css-cascade.js';
import { routerSource } from './page-files.js';
import { readFileSync } from './read-source.js';

/* ===========================================================================
 * DOM-Doppel
 * ======================================================================== */

// Seit Rezepte PR 2c zeichnet die Seite mit lit-html: der Baum ist der aus
// test/fake-dom.js (ihm kann lit-html Knoten einhaengen), nicht mehr ein
// eigenes Doppel. Zwei Eigenheiten des alten Doppels bleiben, weil der
// Baustein Liste + Detail sie liest: ein ausgeblendetes Element hat keine
// Boxen (die Vorwahl zaehlt nur SICHTBARE Zeilen), alle anderen eine.
// Lose wie das Doppel davor: die Faelle fragen Selektoren, deren Treffer sie zusichern.
const { FakeDocument, FakeElement } = /** @type {any} */ (await import('./fake-dom.js'));
FakeElement.prototype.getClientRects = function getClientRects() {
  return this.closest('[hidden]') ? [] : [this.getBoundingClientRect()];
};

/* ===========================================================================
 * Die Andock-Funktionen des Routers, aus dem Quelltext geschnitten
 * ======================================================================== */

/** Index hinter der schliessenden Klammer zu src[open], Strings/Templates/Kommentare uebersprungen. */
function closingBrace(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 1; continue; }
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); continue; }
    if (c === '"' || c === "'" || c === '`') {
      for (i += 1; i < src.length && src[i] !== c; i += 1) if (src[i] === '\\') i += 1;
      continue;
    }
    if (c === '{') depth += 1;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  throw new Error('keine schliessende Klammer');
}

function functionSource(src, name) {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `shell/router/fab-dock.ts hat keine Funktion ${name}() mehr - der Test misst nichts`);
  return src.slice(start, closingBrace(src, src.indexOf('{', start)));
}

const ROUTER = routerSource();
const ROUTER_FUNCTIONS = ['adoptPageFab', 'dockFabIntoToolbar', 'markFabShortcut', 'isDesktopViewport'];

/**
 * Die echten Router-Funktionen, gebunden an das DOM-Doppel - ausgefuehrt in einer
 * vm-Sandbox wie sw.js in test-sw-precache.js. Der Quelltext ist shell/router/fab-dock.ts aus
 * diesem Baum, keine Fremdeingabe.
 */
const { syncFabName, fabActionLabel } = await import('../public/utils/fab.ts');

function routerFabFunctions(doc, win) {
  // Die Namensregel des FAB (angedockt vs. schwebend) lebt in utils/fab.ts und
  // ist im Router importiert - die Sandbox bekommt sie wie der Router.
  const context = createContext({ document: doc, window: win, syncFabName, fabActionLabel });
  const source = ROUTER_FUNCTIONS.map((n) => functionSource(ROUTER, n)).join('\n');
  return runInContext(`${source}\n;({ adoptPageFab })`, context);
}

/* ===========================================================================
 * Die Seite, wie renderPage() sie aufbaut
 * ======================================================================== */

const recipe = (id, source) => ({ id, title: `Rezept ${id}`, source, ingredients: [], notes: '', meal_types: [] });

/**
 * Adresse und History, soweit Liste + Detail sie liest (utils/master-detail.ts
 * schreibt `?open=` per pushState/replaceState und liest `location`).
 * `window.location` und `location` sind derselbe Gegenstand, wie im Browser.
 */
function fakeAddress(path) {
  const loc = { url: new URL(path, 'http://yuvomi.test') };
  for (const key of ['href', 'pathname', 'search', 'hash']) {
    Object.defineProperty(loc, key, { get: () => loc.url[key], enumerable: true });
  }
  const history = {
    state: null,
    length: 1,
    pushState(state, _title, to) { loc.url = new URL(to, loc.url); this.state = state; this.length += 1; },
    replaceState(state, _title, to) { loc.url = new URL(to, loc.url); this.state = state; },
  };
  return { location: loc, history };
}

/**
 * Rendert die Rezepte-Seite in ein frisches Doppel und dockt den FAB an wie
 * `renderPage()`: `adoptPageFab()` nach dem synchronen Teil von `render()`,
 * dann `await render`, dann `adoptPageFab()` noch einmal. Liefert das Doppel.
 *
 * `split` steht fuer die Container Query in layout.css: ab der Schwelle ist die
 * Detailspalte `display: flex`, darunter `none` - und genau das fragt der
 * Baustein ab (`getComputedStyle`), statt eine eigene Schwelle zu fuehren.
 */
async function renderRecipesPage(recipes, { split = false, path = '/recipes', meals = [] } = {}) {
  const doc = new FakeDocument();
  const { location, history } = fakeAddress(path);
  const win = {
    location,
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    yuvomi: { showToast() {}, navigate() {}, isModuleDisabled: () => false },
  };
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.location = location;
  globalThis.history = history;
  globalThis.CSS ??= { escape: (value) => String(value).replace(/["\\]/g, '\\$&') };
  globalThis.getComputedStyle = (el) => ({
    display: el.classList.contains('split-view__detail') ? (split ? 'flex' : 'none') : 'block',
  });
  globalThis.HTMLElement ??= class {};
  globalThis.customElements ??= { get: () => undefined, define() {} };
  globalThis.__apiStub = {
    get: async (url) => ({ data: url === '/recipes' ? recipes : url === '/meals' ? meals : [] }),
  };

  // Die Shell, soweit das Andocken sie liest: die FAB-Ebene und der Scrollport.
  const layer = doc.createElement('div');
  layer.id = 'fab-layer';
  const main = doc.createElement('main');
  main.id = 'main-content';
  const wrapper = doc.createElement('div');
  wrapper.className = 'page-transition';
  main.append(wrapper);
  doc.body.append(layer, main);

  const { render } = await import('../public/pages/recipes/index.ts');
  const { adoptPageFab } = routerFabFunctions(doc, win);
  const pending = render(/** @type {any} */ (wrapper));
  adoptPageFab();
  await pending;
  adoptPageFab();
  return doc;
}

/** Der FAB im Doppel - angedockt, schwebend oder (Befund) gar nicht mehr da. */
function newRecipeButton(doc) {
  return doc.querySelector('#fab-new-recipe');
}

/** Nur Primitive in die Zusicherungen, siehe unten. */
function assertButtonUsable(doc, when) {
  const fab = newRecipeButton(doc);
  assert.ok(fab !== null,
    `${when}: der Neu-Knopf steht nicht mehr im DOM - ein replaceChildren() auf seinem Slot hat ihn entfernt`);
  assert.ok(fab.classList.contains('page-fab--docked'), `${when}: der Knopf wurde nicht angedockt - der Test misst den Desktop-Fall nicht`);
  const hiddenAncestor = fab.closest('[hidden]');
  assert.equal(hiddenAncestor ? `${hiddenAncestor.localName}#${hiddenAncestor.id}.${hiddenAncestor.className}` : null, null,
    `${when}: der Neu-Knopf steht in einem [hidden]-Container`);
  assert.equal(fab.isConnected, true, `${when}: der Neu-Knopf haengt nicht im Dokument`);
  assert.equal(doc.querySelector('#recipes-source-filter').contains(fab), false,
    `${when}: der Neu-Knopf steht im Container des Quellenfilters`);
}

/* ===========================================================================
 * Tests
 * ======================================================================== */

test('Doppel: Selektoren, hidden und insertAdjacentHTML verhalten sich wie im Browser', () => {
  // Gegenprobe zum Doppel selbst: ein Selektor, der still nichts findet, liesse
  // die Tests unten ueber nichts gruen werden.
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  host.className = 'zz-host';
  doc.body.append(host);
  host.insertAdjacentHTML('beforeend', '<nav class="zz-a" hidden><button type="button" data-zz-value="x" class="zz-b">x</button><br></nav><p class="zz-c">t</p>');
  assert.equal(doc.querySelector('.zz-host > .zz-a .zz-b[data-zz-value="x"]')?.textContent, 'x');
  assert.equal(doc.querySelector('.zz-b').closest('[hidden]'), doc.querySelector('.zz-a'));
  assert.equal(doc.querySelectorAll('.zz-host :not(.zz-a)').length, 3, 'button, br und p');
  assert.equal(doc.querySelector('.zz-c').closest('[hidden]'), null);
  const b = doc.querySelector('.zz-b');
  host.append(b);
  assert.equal(b.parentElement, host, 'appendChild zieht um, statt zu kopieren');
  doc.querySelector('.zz-a').replaceChildren();
  assert.equal(b.isConnected, true);
  host.replaceChildren();
  assert.equal(b.isConnected, false, 'replaceChildren nimmt den Knoten aus dem Dokument');
  let clicks = 0;
  b.addEventListener('click', () => { clicks += 1; });
  b.click();
  assert.equal(clicks, 1, 'click() ruft die Listener');
  // fake-dom kennt die vier Kombinatoren; eine Pseudoklasse, die es nicht
  // kennt, WIRFT, statt still nichts zu treffen.
  assert.equal(doc.querySelector('.zz-a + .zz-c'), null, 'die Geschwister sind mit dem Host fort');
  assert.throws(() => doc.querySelector('.zz-host:hover'));
});

test('Router: die Andock-Funktionen sind aus router.js lesbar', () => {
  // Reichweite: faende der Schnitt eine Funktion nicht mehr, liefe der Test
  // unten gegen gar kein Andocken und waere gruen, weil nichts gedockt wurde.
  const { adoptPageFab } = routerFabFunctions(new FakeDocument(), { matchMedia: () => ({ matches: true }) });
  assert.equal(typeof adoptPageFab, 'function');
  assert.match(functionSource(ROUTER, 'dockFabIntoToolbar'), /\.page-toolbar__actions/,
    'dockFabIntoToolbar sucht seinen Slot nicht mehr ueber .page-toolbar__actions - Test und Guard pruefen den falschen Slot');
});

for (const [label, recipes] of [
  ['ohne gespiegelte Rezepte', [recipe(1, 'native'), recipe(2, 'native')]],
  ['mit gespiegelten Rezepten', [recipe(1, 'native'), recipe(2, 'mealie')]],
]) {
  test(`Rezepte, Desktop, ${label}: der Neu-Knopf ist angedockt, sichtbar und im DOM`, async () => {
    // Nur Primitive in die Zusicherungen: ein Element als `actual` liesse node
    // beim Fehlschlag den ganzen Knotengraph samt Dokument inspizieren - gemessen
    // 17 s fuer einen einzigen roten Fall.
    const doc = await renderRecipesPage(recipes);
    const mirrored = recipes.some((r) => r.source !== 'native');
    const filter = doc.querySelector('#recipes-source-filter');
    assert.ok(filter !== null, 'der Quellenfilter-Container fehlt');
    assert.equal(filter.hidden, !mirrored, 'der Filter steht genau dann, wenn es gespiegelte Rezepte gibt');
    assertButtonUsable(doc, 'nach dem Rendern');

    // Der `n`-Kurzbefehl erreicht denselben Knopf (utils/fab.ts, wie im Router).
    const { triggerPageFab } = await import('../public/utils/fab.ts');
    let reached = false;
    newRecipeButton(doc).click = () => { reached = true; };
    assert.equal(triggerPageFab(doc), true, 'der n-Kurzbefehl findet keinen .page-fab');
    assert.equal(reached, true, 'der n-Kurzbefehl loest einen anderen Knopf aus');

    // renderSourceFilter() laeuft nicht nur einmal: jede Wahl im Filtermenue baut
    // ihn neu. Gewaehlt wird wie im Browser, ueber den Menuepunkt.
    if (mirrored) {
      const option = doc.querySelector('#recipes-source-filter [data-source-value="mealie"]');
      assert.ok(option !== null, 'der Menuepunkt "mealie" fehlt - der Filter wurde nicht gebaut');
      option.click();
      assert.ok(doc.querySelector('#recipes-source-filter [data-source-value="mealie"][aria-checked="true"]') !== null,
        'die Wahl kam im Filter nicht an - der Test misst den zweiten Durchlauf nicht');
      assertButtonUsable(doc, 'nach einer Wahl im Filtermenue');
    }
  });
}

/* ===========================================================================
 * Liste + Detail (Breitenregel, Regime 2 - DESIGN.md)
 *
 * Dasselbe echte render() im selben Doppel, jetzt mit der Frage, was eine
 * Zeile TUT: ab der Schwelle waehlt sie aus und das Rezept steht rechts in der
 * Detailspalte, darunter klappt sie auf wie bisher. Beide Darstellungen haengen
 * an derselben Adresse `?open=<id>` - dem Deep-Link, den die Essenskarten
 * setzen (#936). Die Schwelle selbst ist CSS (layout.css, PAGE-019); hier legt
 * `split` um, was `getComputedStyle` fuer die Spalte meldet.
 * ======================================================================== */

const dish = (id, source = 'native') => ({
  id,
  title: `Gericht ${id}`,
  source,
  ingredients: [{ name: `Zutat ${id}`, quantity: '1' }],
  notes: '',
  meal_types: [],
});
const DISHES = [dish(1), dish(2), dish(3, 'mealie')];

/** Klick mit Bubbling bis zur Wurzel: die Zeilen haengen an EINEM delegierten Listener. */
function clickBubbling(el) {
  el.click();
}

/** Die paint()-Kette des Bausteins ist async - einmal die Mikrotasks leeren. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * `state` der Seite ueberlebt einen Seitenwechsel (recipes.js) - und damit auch
 * die Filterwahl aus dem FAB-Test oben. Jeder Fall hier beginnt ungefiltert.
 */
async function renderFresh(recipes, opts) {
  const { __test } = await import('../public/pages/recipes/index.ts');
  __test.state.query = '';
  __test.state.sourceFilter = 'all';
  return renderRecipesPage(recipes, opts);
}

const paneTitle = (doc) => doc.querySelector('#recipes-detail [data-md-body] .split-view__detail-title')?.textContent ?? null;
const toggleOf = (doc, id) => doc.querySelector(`.recipe-row__toggle[data-id="${id}"]`);

test('Liste + Detail: die Seite traegt das Regime und die Spalte neben der Liste', async () => {
  const doc = await renderFresh(DISHES, { split: true });
  const page = doc.querySelector('.recipes-page');
  assert.ok(page?.classList.contains('app-page--list-detail'), 'die Seitenwurzel ist nicht der Container der Schwelle');
  const split = doc.querySelector('.recipes-page > .split-view');
  assert.ok(split !== null, 'keine .split-view an der Stelle des Scrollports');
  assert.ok(doc.querySelector('.split-view > #recipes-list.split-view__list') !== null, 'die Liste ist nicht die linke Spalte');
  assert.equal(doc.querySelector('.split-view > #recipes-detail')?.getAttribute('aria-label'), 'recipes.detailPaneLabel',
    'die Detailspalte hat keinen zugaenglichen Namen');
  assert.equal(doc.querySelectorAll('.recipe-row-item[data-md-id]').length, 3, 'nicht jede Zeile ist auswaehlbar');
  assert.equal(doc.querySelectorAll('.recipe-row__toggle[data-md-focus]').length, 3, 'die Pfeiltasten finden keinen Hauptknopf');
});

test('Liste + Detail, ab der Schwelle: ?open= waehlt aus, das Rezept steht rechts, die Zeile klappt nicht auf', async () => {
  const doc = await renderFresh(DISHES, { split: true, path: '/recipes?open=2' });
  await settle();
  assert.equal(paneTitle(doc), 'Gericht 2', 'der Deep-Link zeichnet das Rezept nicht in die Spalte');
  assert.equal(doc.querySelector('[data-md-empty]').hidden, true, 'der Leerzustand steht noch');
  assert.ok(doc.querySelector('.recipe-row-item[data-md-id="2"]').classList.contains('is-selected'), 'die Zeile ist nicht markiert');
  assert.equal(doc.querySelector('#recipe-detail-2'), null, 'R19: in der Liste steht kein Aufklapper mehr');
  // Der Inhalt ist der des Leseblatts - dieselbe Quelle, dieselben Aktionen.
  assert.ok(doc.querySelector('#recipes-detail .recipe-detail--pane [data-action="add-to-meals"][data-id="2"]') !== null,
    'der Kreislauf-Ausgang fehlt in der Spalte');
  // R19: Bearbeiten ist der Primaerknopf am Ende des Fusses der Spalte.
  const edit = doc.querySelector('#recipes-detail .split-view__detail-footer #recipes-detail-edit');
  assert.ok(edit !== null, 'ein eigenes Rezept braucht Bearbeiten am Fuss');
  assert.match(edit.className, /btn--primary/);

  clickBubbling(toggleOf(doc, 1));
  await settle();
  assert.equal(location.search, '?open=1', 'die Auswahl steht nicht in der Adresse');
  assert.equal(history.length, 2, 'ein Klick ist ein Schritt fuer die Zurueck-Taste (pushState)');
  assert.equal(paneTitle(doc), 'Gericht 1');
});

test('Liste + Detail, ab der Schwelle ohne ?open=: das erste Rezept steht gleich rechts, ohne History-Eintrag', async () => {
  // L2 (R10): der Einstieg zeigt rechts einen Eintrag statt „Waehle ein
  // Rezept" - wie Mail. Die Liste entsteht NACH dem Einhaengen; die Vorwahl
  // kommt ueber refresh() aus renderRecipeList.
  const doc = await renderFresh(DISHES, { split: true });
  await settle();
  assert.equal(paneTitle(doc), 'Gericht 1', 'die Spalte zeigt beim Einstieg kein Rezept');
  assert.equal(location.search, '?open=1');
  assert.equal(history.length, 1, 'die Vorwahl ersetzt, sie stapelt nicht');
});

test('Liste + Detail, unter der Schwelle: keine Vorwahl, kein Blatt beim Einstieg', async () => {
  let opened = 0;
  globalThis.__openDetailView = () => { opened += 1; };
  try {
    const doc = await renderFresh(DISHES, { split: false });
    await settle();
    assert.equal(location.search, '', 'mobil waehlt der Einstieg nichts');
    assert.equal(opened, 0, 'ohne ?open= geht kein Blatt auf');
    assert.equal(doc.querySelector('#recipe-detail-1'), null, 'kein Aufklapper in der Liste');
  } finally {
    delete globalThis.__openDetailView;
  }
});

test('Liste + Detail, ab der Schwelle: der Hauptknopf sagt nicht "eingeklappt", wenn er auswaehlt', async () => {
  const doc = await renderFresh(DISHES, { split: true });
  const toggle = toggleOf(doc, 1);
  assert.equal(toggle.getAttribute('aria-expanded'), null, 'aria-expanded an einem Knopf, der nie aufklappt');
  assert.equal(toggle.getAttribute('aria-controls'), 'recipes-detail', 'der Knopf steuert die Detailspalte');
  assert.ok(doc.querySelector('#recipes-list').classList.contains('recipes-list--split'),
    'ohne die Klasse bleiben Aufklapper und Chevron im Stylesheet stehen');
});

test('Liste + Detail, ab der Schwelle: ein gespiegeltes Rezept ist schreibgeschuetzt, auch im Kopf', async () => {
  const doc = await renderFresh(DISHES, { split: true, path: '/recipes?open=3' });
  await settle();
  assert.equal(paneTitle(doc), 'Gericht 3');
  assert.equal(doc.querySelector('#recipes-detail #recipes-detail-edit') === null, true, 'Bearbeiten an einem Mealie-Rezept - der Server weist es ab');
  const labels = doc.querySelectorAll('#recipes-detail .split-view__detail-footer button')
    .map((b) => b.getAttribute('aria-label') ?? b.textContent);
  assert.deepEqual(labels, ['recipes.duplicate'], 'gespiegelt bleibt nur Duplizieren');
});

test('Liste + Detail: eine unbekannte ID faellt auf den Leerzustand zurueck und raeumt die Adresse', async () => {
  const doc = await renderFresh(DISHES, { split: true, path: '/recipes?open=99' });
  await settle();
  assert.equal(doc.querySelector('[data-md-empty]').hidden, false, 'der Leerzustand fehlt');
  assert.equal(location.search, '', 'die Adresse nennt ein Rezept, das es nicht gibt');
});

// R19 (Critique 2026-10-16, "Zeilentipp hat vier Bedeutungen"): unter der
// Schwelle OEFFNET die Zeile das Rezept als Leseblatt, statt aufzuklappen -
// wie Kontakte, Inventar und Aufgaben. Der Deep-Link (#936) tut dasselbe.
test('Liste + Detail, unter der Schwelle: ?open= und ein Tipp oeffnen das Rezept als Leseblatt', async () => {
  const opened = [];
  globalThis.__openDetailView = (opts) => { opened.push(opts); };
  try {
    const doc = await renderFresh(DISHES, { split: false, path: '/recipes?open=2' });
    await settle();
    assert.deepEqual(opened.map((o) => o.title), ['Gericht 2'], 'der Deep-Link oeffnet das Rezept nicht (#936)');
    assert.equal(opened[0].key, 'recipe:2');
    const actions = opened[0].actions.map((a) => [a.id, a.variant]);
    assert.deepEqual(actions.at(-1), ['recipe-sheet-edit', 'primary'], 'Bearbeiten ist der Primaerknopf am Ende');
    assert.equal(toggleOf(doc, 2).getAttribute('aria-expanded'), null, 'kein Aufklapper mehr');
    assert.equal(toggleOf(doc, 2).getAttribute('aria-haspopup'), 'dialog', 'der Knopf oeffnet ein Blatt');
    assert.equal(paneTitle(doc), null, 'unter der Schwelle wird in die (unsichtbare) Spalte nichts gezeichnet');
    assert.equal(doc.querySelector('#recipes-list').classList.contains('recipes-list--split'), false);

    clickBubbling(toggleOf(doc, 1));
    await settle();
    assert.deepEqual(opened.map((o) => o.title), ['Gericht 2', 'Gericht 1'], 'ein Tipp oeffnet das Rezept');
    assert.equal(doc.querySelector('#recipe-detail-1'), null, 'und klappt nichts auf');
  } finally {
    delete globalThis.__openDetailView;
  }
});

test('Liste + Detail: in der schmalen Zeile stehen Zutatenzahl und "Diese Woche geplant" zusammen unter dem Namen', async () => {
  // Die Listenbahn der Detailspalte ist 420-520px breit, die Zeile darin
  // ~424px - also immer in der Schmalfassung (`@container list-rows` bis 30rem).
  // Dort rueckte nur die Zutatenzahl unter den Namen, und "· Diese Woche
  // geplant" blieb mit fuehrendem Mittelpunkt allein neben dem Namen stehen
  // (gemessen 1440x900, 2026-09-26). Der Slot haelt beide Angaben zusammen.
  const doc = await renderFresh(DISHES, { split: true, meals: [{ id: 7, recipe_id: 1 }] });
  const sub = doc.querySelector('.recipe-row-item[data-md-id="1"] .recipe-row__toggle > .recipe-row__sub');
  assert.ok(sub !== null, 'kein gemeinsamer Slot fuer die zweite Zeile');
  assert.equal(sub.querySelectorAll('.list-row__meta').length, 1, 'die Zutatenzahl steht nicht im Slot');
  assert.equal(sub.querySelectorAll('.recipe-row__planned').length, 1, 'die Planungsangabe steht nicht im Slot');

  const css = readFileSync(new URL('../public/styles/recipes.css', import.meta.url), 'utf8');
  const rules = [...eachRule(css)].filter(({ selector }) => selector.trim() === '.recipe-row__sub');
  const base = rules.find(({ at }) => at.length === 0);
  const narrow = rules.find(({ at }) => at.join(' ').includes('@container list-rows (max-width: 30rem)'));
  assert.match(base?.body ?? '', /display:\s*contents/, 'breit muss der Slot unsichtbar sein - sonst aendert sich die breite Zeile');
  assert.match(narrow?.body ?? '', /display:\s*block/, 'schmal muss der Slot die Angaben als Text hintereinander setzen');
  assert.match(narrow?.body ?? '', /flex:\s*1 0 100%/, 'schmal muss der Slot eine eigene Zeile unter dem Namen sein');
});

/*
 * EIN BENANNTES ZIEL SCHLAEGT EINEN ALTEN FILTER - AUCH DAS EIGENE (Codex an
 * #1477, Runde 3). Duplizieren und Neu waehlen das neue Rezept in der Spalte
 * aus. Die Kopie ist immer nativ (duplicateRecipe postet ohne Quelle); steht
 * der Quellenfilter auf "Mealie", faellt sie aus der Liste - und rechts stand
 * ein Rezept ohne Zeile links. Dieselbe Regel wie beim Deep-Link (#936): die
 * Filter fallen weg, bevor ausgewaehlt wird.
 */
test('Liste + Detail: die Kopie eines gespiegelten Rezepts unter dem Quellenfilter steht links UND rechts', async () => {
  const doc = await renderFresh(DISHES, { split: true, path: '/recipes?open=3' });
  await settle();
  const { __test } = await import('../public/pages/recipes/index.ts');
  clickBubbling(doc.querySelector('[data-source-value="mealie"]'));
  assert.equal(__test.state.sourceFilter, 'mealie');
  assert.deepEqual(doc.querySelectorAll('.recipe-row-item[data-md-id]').map((r) => r.dataset.mdId), ['3'],
    'der Quellenfilter greift nicht - der Test misst den Fall nicht');

  globalThis.__apiStub.post = async (url, body) => {
    assert.equal(url, '/recipes');
    return { data: { ...dish(4), title: body.title } };
  };
  const duplicate = doc.querySelectorAll('#recipes-detail .split-view__detail-footer button')
    .find((b) => (b.getAttribute('aria-label') ?? b.textContent) === 'recipes.duplicate');
  assert.ok(duplicate, 'kein Duplizieren im Fuss der Spalte');
  clickBubbling(duplicate);
  await settle();
  await settle();

  assert.equal(location.search, '?open=4', 'die Kopie ist nicht ausgewaehlt');
  assert.equal(paneTitle(doc), 'Gericht 3 (recipes.copySuffix)', 'rechts steht nicht die Kopie');
  const row = doc.querySelector('.recipe-row-item[data-md-id="4"]');
  assert.ok(row !== null, 'rechts steht die Kopie, links fehlt ihre Zeile - der alte Filter hat das benannte Ziel geschlagen');
  assert.ok(row.classList.contains('is-selected'), 'die Zeile der Kopie ist nicht markiert');
  assert.equal(__test.state.sourceFilter, 'all', 'der Quellenfilter steht noch');
});

/*
 * ZURUECK/VOR UNTER DER SCHWELLE KLAPPT DAS GENANNTE REZEPT AUF (Codex an
 * #1477, Thread 4112556732). Eintraege mit `?open=` entstehen in der Spalte;
 * wird das Fenster schmal und geht der Nutzer zurueck, verbraucht der Baustein
 * die Geste (Auswahl und Adresse wandern) - das Akkordeon blieb zu, die
 * Adresse nannte ein Rezept, das nirgends zu sehen war. Dieselbe Einloesung
 * wie beim Laden (openRecipeFromQuery): aufklappen, ins Bild holen.
 */
test('Liste + Detail, unter der Schwelle: Zurueck/Vor auf ?open= oeffnet das Rezept', async () => {
  const opened = [];
  globalThis.__openDetailView = (opts) => { opened.push(opts.title); };
  try {
    const doc = await renderFresh(DISHES, { split: false, path: '/recipes' });
    await settle();
    assert.deepEqual(opened, [], 'vorher zu - sonst misst der Test nichts');
    const { handleMasterDetailPopstate } = await import('../public/utils/master-detail.ts');
    history.pushState(null, '', '/recipes?open=2');
    assert.equal(handleMasterDetailPopstate(), true, 'die Geste gehoert dem Baustein - sonst misst der Test den Seitenneubau');
    await settle();
    assert.deepEqual(opened, ['Gericht 2'], 'die Adresse nennt Rezept 2, nichts ging auf');
    assert.equal(doc.querySelector('#recipes-detail [data-md-body] .split-view__detail-title'), null,
      'unter der Schwelle zeichnet nichts in die unsichtbare Spalte');
  } finally {
    delete globalThis.__openDetailView;
  }
});

/*
 * DIE AUSWAHL WEG -> KEIN DIALOG (#1997, Review an #3390). Die Zuordnung einer
 * Zutat wartet auf den Vorrat, bevor sie aufgeht. Endet in der Zeit die Auswahl
 * des Rezepts, geht sie nicht mehr auf: weder fuer ein abgewaehltes Rezept
 * noch ueber einer Liste, die es nicht mehr zeigt. Der alte Token verglich die
 * Adresse und fing so jedes Entfernen von `?open=`; der Oeffnungswunsch sieht
 * die Adresse nicht, also beendet ihn die Seite dort, wo die Auswahl endet.
 * Jeder Weg einzeln, dazu die Gegenprobe ohne Abwahl.
 */

/**
 * Startet die Zuordnung fuer Rezept `id` und haelt den Vorrat zurueck, bis
 * `answer()` ihn liefert. `opened` zaehlt, was danach aufging.
 */
async function pendingMatch(/** @type {number} */ id) {
  const { __test } = await import('../public/pages/recipes/index.ts');
  const g = /** @type {any} */ (globalThis);
  /** @type {unknown[]} */
  const opened = [];
  g.__openModal = (/** @type {{ title?: string }} */ opts) => { opened.push(opts?.title); };
  /** @type {(v: unknown) => void} */
  let answer = () => {};
  const before = g.__apiStub.get;
  g.__apiStub.get = (/** @type {string} */ url) => (url === '/pantry'
    ? new Promise((resolve) => { answer = resolve; })
    : before(url));
  const recipe = __test.state.recipes.find((/** @type {{ id: number }} */ r) => r.id === id);
  const run = __test.openPantryMatchModal(recipe, `Zutat ${id}`);
  return {
    opened,
    /** Liefert den Vorrat und wartet, bis die Zuordnung entschieden hat. */
    async finish() {
      answer({ data: [] });
      await run;
      await settle();
      delete g.__openModal;
      return opened.length;
    },
  };
}

/** Ein Tastendruck an der Zeile, wie ihn der Browser bis zur Liste reicht. */
function keyAt(/** @type {any} */ el, /** @type {string} */ key) {
  el.dispatchEvent({ type: 'keydown', key, altKey: false, ctrlKey: false, metaKey: false });
}

test('Auswahl weg: ohne Abwahl geht die Zuordnung auf (Gegenprobe)', async () => {
  await renderFresh(DISHES, { split: true, path: '/recipes?open=2' });
  await settle();
  const match = await pendingMatch(2);
  assert.equal(await match.finish(), 1, 'die Zuordnung geht nicht einmal ohne Abwahl auf - der Test misst nichts');
});

test('Auswahl weg: Esc auf der Zeile - die Zuordnung des abgewaehlten Rezepts geht nicht auf', async () => {
  const doc = await renderFresh(DISHES, { split: true, path: '/recipes?open=2' });
  await settle();
  const match = await pendingMatch(2);
  keyAt(toggleOf(doc, 2), 'Escape');
  assert.equal(location.search, '', 'Esc hat nicht abgewaehlt - der Test misst den Weg nicht');
  assert.equal(await match.finish(), 0, 'Esc hat das Rezept abgewaehlt, die Zuordnung ging trotzdem auf');
});

test('Auswahl weg: Zurueck auf einen Eintrag ohne ?open= - die Zuordnung geht nicht auf', async () => {
  await renderFresh(DISHES, { split: true, path: '/recipes' });
  await settle();
  history.pushState(null, '', '/recipes?open=2');
  const { handleMasterDetailPopstate } = await import('../public/utils/master-detail.ts');
  assert.equal(handleMasterDetailPopstate(), true);
  await settle();
  const match = await pendingMatch(2);
  history.replaceState(null, '', '/recipes');
  assert.equal(handleMasterDetailPopstate(), true, 'die Geste gehoert dem Baustein - sonst misst der Test den Seitenneubau');
  assert.equal(await match.finish(), 0, 'Zurueck hat die Auswahl genommen, die Zuordnung ging trotzdem auf');
});

test('Auswahl weg: eine Suche leert die Liste - die Zuordnung geht nicht auf', async () => {
  const doc = await renderFresh(DISHES, { split: true, path: '/recipes?open=2' });
  await settle();
  const match = await pendingMatch(2);
  const input = doc.querySelector('#recipes-search');
  input.value = 'nichts passt';
  input.dispatchEvent({ type: 'input' });
  await new Promise((resolve) => setTimeout(resolve, 260));
  assert.equal(location.search, '', 'die Suche hat die Auswahl nicht genommen - der Test misst den Weg nicht');
  assert.equal(await match.finish(), 0, 'die Liste zeigt das Rezept nicht mehr, die Zuordnung ging trotzdem auf');
});

test('Auswahl weg: unter der Schwelle geht das Leseblatt eines Deep-Links zu - die Zuordnung geht nicht auf', async () => {
  const g = /** @type {any} */ (globalThis);
  /** @type {Array<{ title: string, onClose?: () => void }>} */
  const sheets = [];
  g.__openDetailView = (/** @type {{ title: string, onClose?: () => void }} */ opts) => { sheets.push(opts); };
  try {
    for (const [closes, expected] of [[false, 1], [true, 0]]) {
      sheets.length = 0;
      await renderFresh(DISHES, { split: false, path: '/recipes?open=2' });
      await settle();
      assert.deepEqual(sheets.map((o) => o.title), ['Gericht 2'], 'der Deep-Link oeffnet kein Leseblatt - der Test misst den Weg nicht');
      const match = await pendingMatch(2);
      // Das Blatt geht zu (X, Esc, Wischen): das Modal ruft onClose der Leseansicht.
      if (closes) sheets[0].onClose?.();
      assert.equal(await match.finish(), expected, closes
        ? 'das Blatt ist zu, die Zuordnung ging trotzdem auf'
        : 'das Blatt ist offen: die Zuordnung geht auf (Gegenprobe)');
    }
  } finally {
    delete g.__openDetailView;
  }
});

test('Auswahl weg: unter der Schwelle geht ein per Zeilentipp geoeffnetes Leseblatt zu - die Zuordnung geht nicht auf', async () => {
  const g = /** @type {any} */ (globalThis);
  /** @type {Array<{ title: string, onClose?: () => void }>} */
  const sheets = [];
  g.__openDetailView = (/** @type {{ title: string, onClose?: () => void }} */ opts) => { sheets.push(opts); };
  try {
    const doc = await renderFresh(DISHES, { split: false, path: '/recipes' });
    await settle();
    for (const [closes, expected] of [[false, 1], [true, 0]]) {
      sheets.length = 0;
      clickBubbling(toggleOf(doc, 2));
      await settle();
      assert.deepEqual(sheets.map((o) => o.title), ['Gericht 2'], 'der Tipp oeffnet kein Leseblatt - der Test misst den Weg nicht');
      assert.equal(location.search, '', 'ohne Deep-Link nennt die Adresse das Blatt nicht');
      const match = await pendingMatch(2);
      // Das Blatt geht zu (X, Esc, Wischen): das Modal ruft onClose der Leseansicht.
      if (closes) sheets[0].onClose?.();
      assert.equal(await match.finish(), expected, closes
        ? 'das Blatt ist zu, die Zuordnung ging trotzdem auf'
        : 'das Blatt ist offen: die Zuordnung geht auf (Gegenprobe)');
    }
  } finally {
    delete g.__openDetailView;
  }
});

/*
 * DER KOPF KOMMT NACH DEM FAB (w7, Kalender 2026-09-27). Eine Seite legt ihren
 * FAB im synchronen Teil an, baut den Kopf aber erst nach ihren awaits. Der
 * erste `adoptPageFab()` findet keinen Slot und hebt den FAB schwebend in die
 * Shell-Ebene; der zweite suchte bisher nur unter `#main-content` - dort ist
 * er nicht mehr, also dockte er NIE an (der Kalender tat es seit #754 nicht).
 * Die Regel: steht nach dem Render ein Slot, dockt der schwebende Knopf der
 * Seite an, egal in welcher Reihenfolge Kopf und FAB entstanden.
 */
test('Router: ein FAB, dessen Kopf erst nach dem ersten Umzug entsteht, dockt beim zweiten an', () => {
  const doc = new FakeDocument();
  const win = { matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) };
  const layer = doc.createElement('div');
  layer.id = 'fab-layer';
  const main = doc.createElement('main');
  main.id = 'main-content';
  doc.body.append(layer, main);
  const { adoptPageFab } = routerFabFunctions(doc, win);

  // Synchroner Teil: nur der FAB, noch kein Kopf.
  const fab = doc.createElement('button');
  fab.className = 'page-fab';
  fab.id = 'fab-late-head';
  fab.dataset.dockLabel = 'Termin';
  fab.setAttribute('aria-label', 'Termin hinzufuegen');
  main.append(fab);
  adoptPageFab();
  assert.equal(fab.parentElement, layer, 'ohne Slot schwebt er - sonst misst der Test den falschen Fall');

  // Nach den awaits: der Kopf mit seinem Aktions-Slot.
  const head = doc.createElement('div');
  head.className = 'page-toolbar';
  const slot = doc.createElement('div');
  slot.className = 'page-toolbar__actions';
  head.append(slot);
  main.append(head);
  adoptPageFab();
  assert.equal(fab.parentElement, slot, 'der schwebende Knopf dockt nicht an, obwohl der Kopf jetzt einen Slot hat');
  assert.ok(fab.classList.contains('page-fab--docked'));
  assert.equal(fab.getAttribute('aria-keyshortcuts'), 'n');
  // R20 (WCAG 2.5.3): angedockt nennt ihn sein sichtbares Wort, der Satz ist
  // seine Beschreibung - axe meldete „Abo" gegen „Abonnement hinzufuegen".
  assert.equal(fab.getAttribute('aria-label'), null, 'angedockt kein aria-label, das das sichtbare Wort ueberschreibt');
  assert.equal(fab.dataset.actionLabel, 'Termin hinzufuegen', 'der Satz bleibt am Knopf');
  assert.equal(fab.getAttribute('title'), 'Termin hinzufuegen (n)', 'und steht als Titel mit dem Kuerzel');
});

/*
 * DER TITEL MIT DEM KUERZEL FOLGT DER AKTION (g7, 2026-09-27). markFabShortcut
 * schreibt "<aria-label> (n)" einmal beim Einhaengen; ein Kontext-FAB wechselt
 * danach je Tab Aktion und `aria-label`, der Tooltip blieb stehen ("Eintrag
 * hinzufuegen (n)" auf dem Konten-Tab). Budget zog ihn selbst nach, Gesundheit
 * und Schichtplan nicht - die Stelle gehoert in setPageFabAction.
 */
test('setPageFabAction: der Titel mit dem Kuerzel zieht mit dem aria-label mit, ohne Kuerzel entsteht keiner', async () => {
  const doc = new FakeDocument();
  globalThis.document = doc;
  const { setPageFabAction } = await import('../public/utils/fab.ts');
  const fab = doc.createElement('button');
  fab.setAttribute('aria-label', 'Eintrag hinzufuegen');
  fab.setAttribute('aria-keyshortcuts', 'n');
  fab.setAttribute('title', 'Eintrag hinzufuegen (n)');
  setPageFabAction(/** @type {HTMLElement} */ (/** @type {unknown} */ (fab)), { label: 'Konto hinzufuegen', dockLabel: 'Konto' });
  assert.equal(fab.getAttribute('title'), 'Konto hinzufuegen (n)');
  setPageFabAction(/** @type {HTMLElement} */ (/** @type {unknown} */ (fab)), { hidden: true, dockLabel: 'Konto' });
  assert.equal(fab.getAttribute('title'), 'Konto hinzufuegen (n)', 'ohne neues Label bleibt der letzte Titel');

  const plain = doc.createElement('button');
  setPageFabAction(/** @type {HTMLElement} */ (/** @type {unknown} */ (plain)), { label: 'Notiz hinzufuegen', dockLabel: 'Notiz' });
  assert.equal(plain.getAttribute('title'), null, 'ohne angesagtes Kuerzel kein "(n)" im Titel');
});

// Sammel-Ticket R22-F, F4.7: am Telefon fehlte "Diese Woche geplant" - unter
// 26rem Zeilenbreite blendete eine Regel vom 27.08. die Angabe aus, als die
// Zutatenzahl schmal noch neben dem Namen um ihren Platz rang. Seit dem Slot
// (#1477) steht beides in einer zweiten Zeile; Desktop zeigte die Angabe, das
// Telefon nicht. Jetzt ueberall, und die zweite Zeile bleibt EINE Zeile: lange
// Sprachen enden mit Auslassung (gemessen 320/390/834px in sechs Sprachen,
// Zeile 64px wie vorher; ohne Auslassung ru/el 103px).
test('F4.7: "Diese Woche geplant" steht auch am Telefon, die zweite Zeile bleibt einzeilig', () => {
  const css = readFileSync(new URL('../public/styles/recipes.css', import.meta.url), 'utf8');
  const rules = [...eachRule(css)];
  const hides = rules.filter((r) => /\.recipe-row__planned/.test(r.selector) && /display:\s*none/.test(r.body));
  assert.deepEqual(hides.map((r) => `${r.at.join(' ')} ${r.selector}`), [], 'eine Breite blendet die Planungsangabe aus');
  const narrow = rules.find((r) => r.selector.trim() === '.recipe-row__sub' && r.at.some((a) => /list-rows \(max-width: 30rem\)/.test(a)));
  assert.match(narrow?.body ?? '', /white-space:\s*nowrap/, 'die zweite Zeile bricht in langen Sprachen um');
  assert.match(narrow?.body ?? '', /text-overflow:\s*ellipsis/);
  assert.match(narrow?.body ?? '', /overflow:\s*hidden/);
});

// Rezepte PR 2c (Phase 4): recipes.css zieht von `legacy` nach `pages`. Die
// Kuerzung um die Kuechen-Leiste stand in kitchen-tabs.css (`legacy`) und gewann
// dort per Spezifitaet; in `pages` gewaenne `.recipes-page { height: 100% }`.
// Der Golden Master misst `height` nicht (STYLE_PROPS, test/page-golden.js).
test('recipes.css steht ganz in `pages`, und unter der Kuechen-Leiste kuerzt die Seite aus EINER Quelle', () => {
  const css = sheet('recipes.css');
  assert.deepEqual(css.rules.filter((r) => r.layer !== 'pages').map((r) => r.selector.trim()), [],
    'jede Regel der Seite liegt in @layer pages');
  assert.ok(css.rules.length > 50, 'Vorbedingung: das Blatt ist gelesen');
  const page = elementOf('<main class="has-kitchen-tabs"><div class="recipes-page"></div></main>', '.recipes-page');
  for (const env of [PHONE, DESKTOP]) {
    assert.equal(css.value(page, 'height', { env }), `calc(100% - ${token('--kitchen-tabs-height')})`, `${env.viewport}px`);
    assert.equal(sheet('kitchen-tabs.css').value(page, 'height', { env }), null, 'kitchen-tabs.css nennt .recipes-page nicht mehr');
  }
});
