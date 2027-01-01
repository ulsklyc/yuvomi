/**
 * Test: App-Shortcut `?new` (#3009)
 * Zweck: `/calendar?new` und `/tasks?new` koennen als Manifest-Eintrag nur eine
 *        Adresse tragen, keinen Klick. consumeNewShortcut() (utils/fab.ts)
 *        holt den Parameter aus der Adresse - per replaceState, damit ein
 *        Neuladen den Dialog nicht erneut oeffnet - und loest danach dieselbe
 *        Primaeraktion aus wie der `n`-Kurzbefehl (triggerPageFab).
 * Ausführen: node --test test/test-pwa-shortcuts.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { consumeNewShortcut } from '../public/utils/fab.ts';

/**
 * Ein Dokument mit genau einem `.page-fab`, fuer triggerPageFab() darin.
 * @param {{ readonly?: boolean }} [opts]
 */
function fakeDoc({ readonly = false } = {}) {
  let clicked = 0;
  let focused = 0;
  const fab = {
    focus: () => { focused++; },
    click: () => { clicked++; },
  };
  const body = {};
  const doc = {
    documentElement: { hasAttribute: (/** @type {string} */ name) => readonly && name === 'data-module-readonly' },
    body,
    activeElement: body,
    querySelector: (/** @type {string} */ sel) => (sel === '.page-fab' ? fab : null),
  };
  return { doc: /** @type {any} */ (doc), clicks: () => clicked, focuses: () => focused };
}

/** @param {string} href */
function fakeAddress(href) {
  const url = new URL(href);
  const loc = { get search() { return url.search; }, get pathname() { return url.pathname; }, get hash() { return url.hash; } };
  const writes = /** @type {Array<{ state: unknown, to: string }>} */ ([]);
  const hist = { state: /** @type {unknown} */ ({ some: 'state' }), replaceState(/** @type {unknown} */ state, /** @type {string} */ _title, /** @type {string} */ to) { writes.push({ state, to }); } };
  return { loc: /** @type {any} */ (loc), hist: /** @type {any} */ (hist), writes };
}

test('?new: wird aus der Adresse genommen und loest den Seiten-FAB aus', () => {
  const { loc, hist, writes } = fakeAddress('https://yuvomi.test/calendar?new');
  const { doc, clicks } = fakeDoc();
  assert.equal(consumeNewShortcut(loc, hist, doc), true);
  assert.equal(clicks(), 1, 'triggerPageFab hat den FAB geklickt');
  assert.deepEqual(writes, [{ state: { some: 'state' }, to: '/calendar' }],
    'die Adresse steht ohne ?new, derselbe history.state bleibt');
});

test('?new: andere Parameter und der Hash bleiben', () => {
  const { loc, hist, writes } = fakeAddress('https://yuvomi.test/tasks?group=3&new#details');
  const { doc } = fakeDoc();
  consumeNewShortcut(loc, hist, doc);
  assert.equal(writes[0].to, '/tasks?group=3#details');
});

test('ohne ?new: keine Adressaenderung, kein Klick', () => {
  const { loc, hist, writes } = fakeAddress('https://yuvomi.test/calendar?date=2026-07-04');
  const { doc, clicks } = fakeDoc();
  assert.equal(consumeNewShortcut(loc, hist, doc), false);
  assert.equal(writes.length, 0);
  assert.equal(clicks(), 0);
});

// Nur-lesen (#467): der Parameter faellt trotzdem - ein Neuladen soll ihn so
// wenig erneut lesen wie im Schreibfall -, aber triggerPageFab() selbst
// klickt nichts, wo die Seite keine Anlege-Affordance anbietet.
test('?new auf einer Nur-lesen-Seite: Parameter faellt, kein Klick', () => {
  const { loc, hist, writes } = fakeAddress('https://yuvomi.test/tasks?new');
  const { doc, clicks } = fakeDoc({ readonly: true });
  assert.equal(consumeNewShortcut(loc, hist, doc), true);
  assert.equal(writes[0].to, '/tasks');
  assert.equal(clicks(), 0, 'Nur-lesen: kein FAB-Klick');
});

test('?new ohne eigenen Wert (boolesches Flag) zaehlt als vorhanden', () => {
  const { loc, hist } = fakeAddress('https://yuvomi.test/calendar?new=');
  const { doc, clicks } = fakeDoc();
  assert.equal(consumeNewShortcut(loc, hist, doc), true);
  assert.equal(clicks(), 1);
});
