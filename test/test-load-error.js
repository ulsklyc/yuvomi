/**
 * Tests: Ladefehler nennen die Ursache (Critique R19, 2026-10-16)
 *
 * `mountLoadError` bekam an 17 Stellen fest "Bitte pruefe die Verbindung" und
 * zeigte darunter einen rohen Chip "HTTP 429". Bei einer Bremse oder einem
 * Serverfehler schickte das die Familie an ihr WLAN. Jetzt kommt der Satz aus
 * dem Fehler (loadErrorSentence), die Beschreibung des Aufrufers ist nur noch
 * der Rueckfall, und der Statuscode steht in den aufklappbaren Details.
 *
 * Ausfuehren: node --loader ./test/test-browser-loader.mjs --test test/test-load-error.js
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { pageSource } from './page-files.js';
import { installMiniDom, MiniElement } from './mini-dom.js';
import { withStage } from './overview-harness/stage.js';

installMiniDom();
const { mountLoadError, loadErrorHTML } = await import('../public/utils/empty-state.ts');

function setOnline(onLine) {
  Object.defineProperty(globalThis, 'navigator', { value: { onLine }, configurable: true, writable: true });
}
beforeEach(() => setOnline(true));

const mount = (opts) => {
  const target = new MiniElement('div');
  mountLoadError(target, {
    title: 'Budget konnte nicht geladen werden',
    description: 'common.loadErrorDescription',
    retryLabel: 'common.retry',
    onRetry: () => {},
    ...opts,
  });
  return target.innerHTML;
};

test('eine Bremse (429) sagt "kurz warten" und legt den Code in die Details', () => {
  const html = mount({ error: { status: 429, retryAfter: '30', data: { error: 'Too many requests.' } } });
  assert.match(html, /<p class="empty-state__description">common\.errorRateLimited<\/p>/);
  assert.doesNotMatch(html, /common\.loadErrorDescription/, 'der feste Verbindungssatz steht noch da');
  assert.doesNotMatch(html, /empty-state__hint/, 'der rohe Chip "HTTP 429" steht noch sichtbar da');
  assert.match(html, /<details class="empty-state__details"><summary>common\.errorDetails<\/summary><pre>HTTP 429 \(Retry-After: 30\)<\/pre><\/details>/);
  assert.doesNotMatch(html, /Too many requests/, 'der englische Servertext gehoert nicht in den Satz');
});

test('ein Serverfehler sagt Serverfehler', () => {
  const html = mount({ error: { status: 502, data: { error: 'Bad gateway' } } });
  assert.match(html, /empty-state__description">common\.errorServer</);
  assert.match(html, /<pre>HTTP 502<\/pre>/);
});

test('ohne Antwort bleibt es beim Verbindungssatz, die Details nennen den Wurf', () => {
  const html = mount({ error: new TypeError('Failed to fetch') });
  assert.match(html, /empty-state__description">common\.loadErrorDescription</);
  assert.match(html, /<pre>TypeError: Failed to fetch<\/pre>/);
});

test('eine Ursache ohne eigenen Satz nimmt die Beschreibung des Aufrufers', () => {
  const html = mount({ description: 'health.vitals.loadErrorDesc', error: { status: 400, data: { error: 'Invalid range.' } } });
  assert.match(html, /empty-state__description">health\.vitals\.loadErrorDesc</);
  assert.doesNotMatch(html, /Invalid range/);
});

test('ohne retryLabel gibt es trotzdem einen Ausweg', () => {
  const target = new MiniElement('div');
  mountLoadError(target, { title: 'x', error: { status: 500 }, onRetry: () => {} });
  assert.match(target.innerHTML, /<button[^>]*empty-state__cta[^>]*>.*common\.retry<\/button>/);
});

test('loadErrorHTML verdrahtet ueber attrs und lehnt onRetry ab', () => {
  const html = loadErrorHTML({ title: 'x', error: { status: 429 }, attrs: { 'data-action': 'retry-overview' } });
  assert.match(html, /data-action="retry-overview"/);
  assert.match(html, /common\.errorRateLimited/);
  assert.throws(() => loadErrorHTML({ title: 'x', onRetry: () => {} }), TypeError);
});

// #3347: ein Mitglied ohne Zugriff auf das Modul. Wiederholen aendert daran nichts,
// und "HTTP 403" ist fuer das Mitglied ein Raetsel.
const noAccess = () => ({ status: 403, message: 'common.errorModuleNoAccess', data: { error: 'common.errorModuleNoAccess', code: 403, reason: 'module_access_denied' } });

test('#3347: kein Zugriff auf das Modul zeigt nur den Satz - ohne Wiederholen, ohne HTTP 403', () => {
  for (const html of [mount({ error: noAccess() }), loadErrorHTML({ title: 'x', error: noAccess(), attrs: { 'data-action': 'retry-overview' } })]) {
    assert.match(html, /role="alert"/);
    assert.match(html, /<p class="empty-state__description">common\.errorModuleNoAccess<\/p>/);
    assert.doesNotMatch(html, /<button|common\.retry|retry-overview/, 'ein Wiederholen, das nie gelingen kann');
    assert.doesNotMatch(html, /<details|HTTP 403/, 'der Statuscode steht noch da');
  }
});

test('#3347: jede andere Absage behaelt Wiederholen und Statuscode', () => {
  for (const error of [{ status: 403, data: { code: 403 } }, { status: 403, data: { reason: 'csrf_invalid' } }, { status: 404, data: { reason: 'module_access_denied' } }]) {
    const html = mount({ error });
    assert.match(html, /<button[^>]*empty-state__cta/);
    assert.match(html, new RegExp(`<pre>HTTP ${error.status}</pre>`));
  }
});

test('#3347: faellt der Wiederholen-Knopf mit dem Fokus weg, geht der Fokus in den Seiteninhalt', async () => {
  await withStage({}, async ({ doc }) => {
    setOnline(true);
    const main = /** @type {any} */ (doc.createElement('main'));
    main.setAttribute('id', 'main-content');
    main.setAttribute('tabindex', '-1');
    main.insertAdjacentHTML('beforeend', '<div id="host"></div>');
    const outside = /** @type {any} */ (doc.createElement('button'));
    doc.body.append(main, outside);
    const host = main.querySelector('#host');
    /** @type {(error: any) => unknown} */
    const draw = (error) => mountLoadError(host, { title: 'x', error, onRetry: () => draw(noAccess()) });
    draw({ status: 500 });
    const retry = host.querySelector('.empty-state__cta');
    retry.focus();
    retry.click();
    assert.equal(host.querySelector('.empty-state__cta'), null);
    assert.equal(doc.activeElement, main, 'der Fokus haengt im Leeren');

    outside.focus();
    draw(noAccess());
    assert.equal(doc.activeElement, outside, 'ein Fokus ausserhalb der Karte bleibt, wo er ist');
  });
});

// Kein Toast zusaetzlich zum Fehlerzustand: die Stellen, die bis R19 beides
// taten. Am Quelltext, weil die Seiten im Node-Test nicht laufen - der Lauf im
// Browser steht im Handoff der Runde.
test('Der Schichtplan meldet einen Ladefehler nicht zusaetzlich per Toast', () => {
  const schedule = pageSource('schedule');
  // Die zwei Ladewege mit eigenem Fehlerzustand: der Zeitraum von Tag, Woche und Monat und die Statistik.
  for (const [field, branch] of [['Zeitraum', /ui\.error = error;([^\n]*\n){0,3}/g], ['statistics', /setStatistics\(\{ \.\.\.statistics, loading: false, error[^}]*\}\);([^\n]*\n){0,3}/g]]) {
    const hits = [...schedule.matchAll(/** @type {RegExp} */ (branch))];
    assert.ok(hits.length > 0, `${field}: Fehlerzweig nicht gefunden`);
    for (const [block] of hits) {
      assert.doesNotMatch(block, /showToast/, `${field}: Toast neben dem Fehlerzustand`);
      assert.doesNotMatch(block, /error: true/, `${field}: der Fehler reist als true statt als Objekt`);
    }
  }
  // Das Budget misst test:budget-dialogs an der gezeichneten Seite (Budget PR 3c).
});

// ------------------------------------------------------------------ Der Fehlerbildschirm (shell/router/error-card.ts)

/**
 * Der Bildschirm nach einem Absturz und die Optionen seines Fokus.
 * @param {any} err @param {{ page?: string, home?: boolean }} options @param {(drawn: any) => void} fn
 */
async function crash(err, options, fn) {
  await withStage({}, async ({ doc }) => {
    setOnline(true);
    const { renderError } = await import('../public/shell/router/error-card.ts');
    const host = /** @type {any} */ (doc.createElement('main'));
    host.insertAdjacentHTML('beforeend', '<p id="halb">halb gezeichnet</p>');
    doc.body.append(host);
    /** @type {any[]} */
    const focused = [];
    const proto = Object.getPrototypeOf(host);
    const { focus } = proto;
    proto.focus = function recordFocus(/** @type {any} */ opts) { focused.push(opts); return focus.call(this, opts); };
    try { renderError(host, err, options); } finally { proto.focus = focus; }
    fn({ host, focused, active: doc.activeElement, text: (/** @type {string} */ sel) => host.querySelector(sel)?.textContent.trim() ?? null });
  });
}

test('Absturz EINER Seite: der Bildschirm nennt sie, die Ursache und zwei Auswege', async () => {
  await crash(new TypeError('x is undefined'), { page: 'Notizen', home: true }, ({ host, focused, active, text }) => {
    assert.equal(host.querySelector('#halb'), null, 'der halbe Baum ist abgeraeumt');
    const card = host.children[0];
    assert.equal(card.getAttribute('role'), 'alert');
    assert.equal(text('h1, h2, h3'), 'common.pageFailedTitle{"page":"Notizen"}');
    assert.match(text('.empty-state__description'), /^common\.\w+ common\.pageFailedHint$/, 'erst die Ursache, dann: der Rest laeuft weiter');
    assert.equal(text('#error-reload-btn'), 'common.reload');
    assert.equal(text('#error-home-btn'), 'common.toOverview');
    assert.equal(active, card, 'die Tastatur haengt nicht im abgeraeumten Baum');
    assert.deepEqual(focused, [{ preventScroll: true }]);
  });
});

test('Absturz ohne Shell: allgemeiner Titel, kein Weg zur Uebersicht', async () => {
  await crash({ status: 500, data: { error: 'Ein Satz des Servers.' } }, {}, ({ host, text }) => {
    assert.equal(text('h1, h2, h3'), 'common.errorOccurred');
    assert.equal(text('.empty-state__description'), 'common.errorServer');
    assert.equal(host.querySelector('#error-home-btn'), null);
    assert.ok(host.querySelector('#error-reload-btn'));
  });
});

test('die Details des Absturzes tragen Name, Meldung und Stack - die Kopfzeile nur einmal', async () => {
  const thrown = (/** @type {string} */ stack) => Object.assign(new TypeError('x is undefined'), { stack });
  for (const [err, expected] of [
    [thrown('TypeError: x is undefined\n    at a.js:1'), 'TypeError: x is undefined\n    at a.js:1'],
    [thrown('a@a.js:1'), 'TypeError: x is undefined\na@a.js:1'],
    [thrown(''), 'TypeError: x is undefined'],
    ['nur ein Text', 'nur ein Text'],
  ]) {
    await crash(err, {}, ({ text }) => {
      assert.equal(text('.empty-state__details summary'), 'common.errorDetails');
      assert.equal(text('.empty-state__details pre'), expected);
    });
  }
});

// ------------------------------------------------------------------ Die Grammatik des Leerzustands (utils/empty-state.ts)

test('der Leerzustand: ein Titel ist eine h2, ohne Titel steht keine; die kompakte Form fuehrt nie einen', async () => {
  const { emptyStateEl, emptyHintEl } = await import('../public/utils/empty-state.ts');
  await withStage({}, () => {
    const full = /** @type {any} */ (emptyStateEl({ title: 'Noch nichts', description: 'Ein Satz' }));
    assert.deepEqual([...full.querySelectorAll('.empty-state__title')].map((el) => [el.tag, el.textContent]), [['h2', 'Noch nichts']],
      'auf einer leeren Seite ist er der einzige Inhalt: ohne Ueberschrift ist sie fuer Vorleser strukturlos');
    assert.equal(/** @type {any} */ (emptyStateEl({ description: 'Ein Satz' })).querySelector('h1, h2, h3, .empty-state__title'), null, 'kein leeres h2');
    const hint = /** @type {any} */ (emptyHintEl('Keine Eintraege'));
    assert.ok(hint.classList.contains('empty-state') && hint.classList.contains('empty-state--compact'), 'die kompakte Form ist dieselbe Grammatik');
    assert.equal(hint.querySelector('h1, h2, h3, .empty-state__title'), null, 'ihr Abschnitt traegt den Kopf schon');
    assert.equal(hint.textContent.trim(), 'Keine Eintraege');
  });
});

test('die String-Form des Leerzustands ist die Element-Form, und einen onClick weist sie ab', async () => {
  const { emptyStateEl, emptyStateHTML, emptyHintEl, emptyHintHTML } = await import('../public/utils/empty-state.ts');
  await withStage({}, () => {
    /** @type {any[]} */
    const cases = [
      { title: 'A <b>', description: 'B', hint: 'C', icon: 'inbox' },
      { variant: 'no-results', title: 'A', terms: [{ text: 'Milch', icon: 'search' }] },
      { variant: 'error', title: 'A', details: { summary: 'D', text: 'HTTP 500' }, action: { label: 'Neu', icon: 'plus', attrs: { id: 'neu', 'data-x': '1' } } },
      { title: 'A', className: 'eigen', actions: [{ label: 'Eins' }, { label: 'Zwei' }] },
      { compact: true, description: 'nur ein Satz' },
    ];
    for (const opts of cases) assert.equal(emptyStateHTML(opts), emptyStateEl(opts).outerHTML, JSON.stringify(opts));
    assert.equal(emptyHintHTML('Leer', { icon: 'inbox', className: 'eigen' }), emptyHintEl('Leer', { icon: 'inbox', className: 'eigen' }).outerHTML);
    // Er ueberlebt die Serialisierung nicht: der Knopf waere sichtbar, klickbar und ohne Wirkung.
    assert.throws(() => emptyStateHTML({ title: 'A', action: { label: 'Neu', onClick: () => {} } }), TypeError);
  });
});

test('ein Ladefehler der Kueche und der Aufgaben zeigt den Fehler mit Ausweg, nie den Leerzustand und nie nur einen Toast', async () => {
  // Bei HTTP 500 sagte /shopping "Keine Listen - Neue Liste erstellen" bei 31 Artikeln: der Leerzustand behauptet Datenverlust.
  const down = () => { throw Object.assign(new Error('HTTP 500'), { status: 500, data: {} }); };
  /** @type {[string, string, any][]} */
  const kitchen = [
    // Die Rezeptliste neben der Woche laedt fuer sich und steht.
    ['meals', 'withMeals', { answers: { '/meals': down }, recipes: [{ id: 1, title: 'Suppe', source: 'own', tags: [], ingredients: [] }] }],
    ['recipes', 'withRecipes', { answers: { '/recipes': down } }],
    ['shopping', 'withShopping', { answers: { '/shopping': down } }],
    ['tasks', 'withTasks', { answers: { '/tasks': down } }],
    ['pantry', 'withPantry', { items: [{ get id() { return down(); } }] }],
  ];
  for (const [name, helper, options] of kitchen) {
    const harness = /** @type {any} */ (await import(`./${name}-harness.js`));
    await harness[helper](options, async (/** @type {any} */ page) => {
      const states = [...page.container.querySelectorAll('.empty-state')].filter((el) => !el.closest('.split-view__detail'));
      assert.deepEqual(states.map((el) => el.getAttribute('role')), ['alert'], `${name}: genau der Fehlerzustand`);
      assert.ok(states[0].querySelector('button'), `${name}: ein Weg heraus`);
      assert.deepEqual(page.toasts, [], `${name}: kein Toast daneben`);
    });
  }
});
