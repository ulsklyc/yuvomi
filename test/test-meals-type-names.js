/**
 * Modul: Essensplan - die Namen der Mahlzeiten im Wochenraster
 * Zweck: Der Haushalt darf die vier Mahlzeiten umbenennen (#1058,
 *        `meal_type_names`, schreibbar fuer jedes Mitglied). Der Name ist
 *        TEXT: im Wochenraster stand er an vier Stellen roh im Markup - in der
 *        Typspalte und im Typlabel jedes Platzes (leer, leer nur lesend,
 *        belegt). Ein Name mit spitzen Klammern wurde dort zu Elementen.
 *
 *        Gemessen am gezeichneten Baum (test/fake-dom.js baut aus dem Markup
 *        Elemente und Textknoten), nicht am Quelltext: ein Name darf kein
 *        Element erzeugen und steht wortgleich als Text da.
 *
 * Ausführen: npm run test:meals-type-names
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { FakeDocument, parseHtml } from './fake-dom.js';

const doc = new FakeDocument();
globalThis.document = /** @type {any} */ (doc);
globalThis.HTMLElement = globalThis.HTMLElement ?? class {};
globalThis.customElements = globalThis.customElements ?? { define() {}, get() {} };
globalThis.window = globalThis.window ?? /** @type {any} */ ({});
globalThis.window.matchMedia = /** @type {any} */ (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
globalThis.localStorage = globalThis.localStorage ?? { getItem: () => null, setItem() {}, removeItem() {} };

const { setPermissions, clearPermissions } = await import('../public/permissions.js');
const { primeMealTypeNames } = await import('../public/utils/meal-types.js');
/** @type {any} */
const { __test: meals } = await import('../public/pages/meals/index.ts');

/** Ein Name, der als Markup ein Element waere; als Text bleibt er dieser Text. */
const NAME = '<b class="injected">Abend</b>';

primeMealTypeNames({ meal_type_names: { dinner: NAME } });

/**
 * Die Woche zeichnen wie die Seite, in einen Container mit Raster und Label.
 * @param {Record<string, string>} modules
 */
function drawWeek(modules) {
  setPermissions({ admin: false, modules, widgets: {}, capabilities: {} });
  const container = parseHtml('<div><span id="week-label"></span><div id="week-grid"></div></div>', doc);
  const saved = { currentWeek: meals.state.currentWeek, meals: meals.state.meals, visible: meals.state.visibleMealTypes, error: meals.state.loadError };
  try {
    meals.state.currentWeek = '2026-09-21';
    meals.state.visibleMealTypes = ['dinner'];
    meals.state.loadError = null;
    // Montag belegt, die anderen Tage leer: der belegte Platz und der leere zeichnen ihr Label.
    meals.state.meals = [{ id: 1, date: '2026-09-21', meal_type: 'dinner', title: 'Eintopf', ingredients: [] }];
    meals.renderWeekGridForTest(container);
    return /** @type {any} */ (container.querySelector('#week-grid'));
  } finally {
    Object.assign(meals.state, { currentWeek: saved.currentWeek, meals: saved.meals, visibleMealTypes: saved.visible, loadError: saved.error });
    clearPermissions();
  }
}

/** @param {any} grid @param {string} selector */
const texts = (grid, selector) => [...grid.querySelectorAll(selector)].map((el) => el.textContent);

test('ein umbenannter Mahlzeitname erzeugt im Wochenraster kein Element und steht als Text da', () => {
  const grid = drawWeek({ meals: 'write', shopping: 'write', pantry: 'write' });
  assert.equal(grid.querySelectorAll('.injected').length, 0, 'der Name wurde zu Markup');
  assert.deepEqual(texts(grid, '.week-gutter-label__text'), [NAME], 'Typspalte');
  // Sieben Tage, ein Platz je Tag: Montag belegt, sechs leer.
  assert.deepEqual(texts(grid, '.meal-slot--has-meal .meal-slot__type-text'), [NAME], 'belegter Platz');
  assert.deepEqual(texts(grid, '.meal-slot--empty .meal-slot__type-text'), Array(6).fill(NAME), 'leerer Platz');
});

test('auch nur lesend: der leere Platz nennt den Namen als Text', () => {
  const grid = drawWeek({ meals: 'read', shopping: 'read', pantry: 'read' });
  assert.equal(grid.querySelectorAll('.injected').length, 0, 'der Name wurde zu Markup');
  assert.equal(grid.querySelectorAll('.meal-slot--static').length, 6, 'die leeren Plaetze stehen nur lesend');
  assert.deepEqual(texts(grid, '.meal-slot--static .meal-slot__type-text'), Array(6).fill(NAME));
});
