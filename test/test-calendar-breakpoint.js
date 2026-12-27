/**
 * Modul: Der Kalender ueber die Telefonschwelle (#1504)
 * Zweck: Die Woche ist am Telefon ein 3-Tage-Fenster um den Cursor und am
 *        Desktop die ganze Woche; Label, Pfeile und Ladefenster folgen
 *        derselben Query. Beim Wechsel ueber die Schwelle zeichnete nur der
 *        Monat neu. Gemessen im Browser: 1280 -> 390 liess sieben Spalten zu
 *        je 49px unter "KW 41" stehen, 390 -> 1280 drei Spalten zu je 311px
 *        unter der Tagesspanne.
 *
 *        GEMESSEN WIRD AM AUFRUFER: der Listener, den die Seite an die
 *        MediaQueryList haengt, laeuft gegen den echten Renderer; gezaehlt
 *        werden die Spalten im Markup, das er schreibt, gelesen wird das
 *        Label, das er setzt, und die Abfragen, die er schickt. Gestubt sind
 *        nur die Huellen (Container, matchMedia, api) - test-browser-loader.mjs.
 *
 *        Feste Tage, "heute" steht im Zustand: nichts haengt an der Uhr.
 * Ausfuehren: npm run test:calendar-breakpoint
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { routerSource } from './page-files.js';
import { elementOf, sheet, hasState, at, DESKTOP, PHONE } from './css-cascade.js';

let phone = false;
globalThis.window = globalThis.window ?? {};
// Jede Query der Seite, die nach der Telefonbreite fragt, folgt dem Schalter.
globalThis.window.matchMedia = (query) => /** @type {MediaQueryList} */ (/** @type {unknown} */ ({ matches: /max-width:\s*639px/.test(String(query)) ? phone : false }));
globalThis.window.yuvomi = /** @type {YuvomiApi} */ (/** @type {unknown} */ ({ showToast: () => {} }));
globalThis.ResizeObserver = globalThis.ResizeObserver ?? class { observe() {} disconnect() {} };

const { __test: calendar } = await import('../public/pages/calendar/index.ts');

function node() {
  const classes = new Set();
  const attrs = {};
  return {
    html: '',
    textContent: '',
    title: '',
    dataset: {},
    scrollTop: 0,
    children: [],
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)),
      remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, on) => { if (on ?? !classes.has(c)) classes.add(c); else classes.delete(c); },
      contains: (c) => classes.has(c),
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k] ?? null; },
    removeAttribute(k) { delete attrs[k]; },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 1440 }),
    closest: () => null,
    querySelector() { return node(); },
    querySelectorAll: () => [],
    append() {},
    remove() {},
    focus() {},
    replaceChildren() { this.html = ''; },
    insertAdjacentHTML(_position, markup) { this.html += markup; },
  };
}

/** Die Seite, so weit der Wechsel sie anfasst: Koerper, Label, Pfeile. */
function mountPage() {
  const parts = { '#cal-body': node(), '#cal-label': node(), '#cal-prev': node(), '#cal-next': node(), '#calendar-page': node() };
  const container = {
    isConnected: true,
    querySelector: (sel) => parts[sel] ?? null,
    querySelectorAll: () => [],
  };
  calendar.setContainerForTest(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
  return {
    columns: () => [...parts['#cal-body'].html.matchAll(/class="week-view__col" data-date="(\d{4}-\d{2}-\d{2})"/g)].map((m) => m[1]),
    label: () => parts['#cal-label'].textContent,
    nextLabel: () => parts['#cal-next'].getAttribute('aria-label'),
  };
}

async function withWeek({ cursor }, fn) {
  const previous = { ...calendar.state };
  Object.assign(calendar.state, {
    view: 'week', cursor, today: cursor, weekStart: 1, loadError: null,
    scheduleDisplay: 'compact', layerSchedule: false, layerBirthdays: true, layerHolidays: false,
    layerSchool: false, layerWaste: false, assignedToMe: false,
    people: new Set(), hiddenSources: new Set(),
    events: [], tasks: [], holidays: [], users: [], scheduleEntries: [],
  });
  // Geladen ist das Fenster der Fassung, in der die Seite VOR dem Wechsel stand.
  const loaded = calendar.getRangeForView('week', cursor);
  calendar.state.rangeFrom = loaded.from;
  calendar.state.rangeTo = loaded.to;
  const requests = [];
  globalThis.__apiStub = { get: async (path) => { requests.push(String(path)); return { data: [] }; } };
  try {
    await fn(requests);
  } finally {
    delete globalThis.__apiStub;
    calendar.setContainerForTest(/** @type {HTMLElement} */ (/** @type {unknown} */ (null)));
    Object.assign(calendar.state, previous);
    phone = false;
  }
}

// Mittwoch, 2026-06-17; die Woche beginnt am Montag (weekStart 1).
const WEEK = ['2026-06-15', '2026-06-16', '2026-06-17', '2026-06-18', '2026-06-19', '2026-06-20', '2026-06-21'];

test('Desktop -> Telefon: die Woche wird zum 3-Tage-Fenster, das Label nennt die Spanne', async () => {
  phone = false;
  await withWeek({ cursor: '2026-06-17' }, async () => {
    const page = mountPage();
    phone = true;
    await calendar.onPhoneQueryChange();
    // R20: das Fenster beginnt am Cursor (vorher gestern, heute, morgen).
    assert.deepEqual(page.columns(), ['2026-06-17', '2026-06-18', '2026-06-19'], 'drei Spalten ab dem Cursor');
    assert.match(page.label(), /^calendar\.dayRangeLabel\b.*2026-06-17.*2026-06-19/, 'das Label nennt die sichtbaren Tage, nicht die KW');
    assert.equal(page.nextLabel(), calendar.periodArrowLabels(calendar.periodStepOf('week', { mobile: true })).next,
      'der Pfeil nennt den Schritt des 3-Tage-Fensters');
  });
});

test('Telefon -> Desktop: die Woche zeigt wieder sieben Tage unter der KW', async () => {
  phone = true;
  await withWeek({ cursor: '2026-06-17' }, async () => {
    const page = mountPage();
    phone = false;
    await calendar.onPhoneQueryChange();
    assert.deepEqual(page.columns(), WEEK, 'sieben Spalten, Montag bis Sonntag');
    assert.match(page.label(), /^calendar\.weekNumberLabel\b.*"week":25/, 'das Label nennt die Kalenderwoche');
    assert.equal(page.nextLabel(), calendar.periodArrowLabels(calendar.periodStepOf('week', { mobile: false })).next);
  });
});

test('Cursor am Wochenrand: das Telefonfenster reicht in die Nachbarwoche und wird nachgeladen', async () => {
  // Samstag: am Telefon stehen seit R20 Samstag, Sonntag und der Montag
  // danach - der liegt ausserhalb der geladenen Desktop-Woche.
  phone = false;
  await withWeek({ cursor: '2026-06-20' }, async (requests) => {
    assert.equal(calendar.state.rangeTo, '2026-06-21', 'geladen ist die Desktop-Woche bis Sonntag');
    const page = mountPage();
    phone = true;
    await calendar.onPhoneQueryChange();
    assert.deepEqual(page.columns(), ['2026-06-20', '2026-06-21', '2026-06-22']);
    assert.equal(calendar.state.rangeTo, '2026-06-22', 'das geladene Fenster endet am letzten sichtbaren Tag');
    assert.ok(requests.some((p) => p.startsWith('/calendar?from=')), 'die Termine des neuen Fensters wurden geholt');
  });
});

test('Gleiches Fenster: der Wechsel zeichnet neu, ohne nachzuladen', async () => {
  phone = false;
  await withWeek({ cursor: '2026-06-17' }, async (requests) => {
    const page = mountPage();
    phone = true;
    await calendar.onPhoneQueryChange();
    assert.equal(page.columns().length, 3, 'neu gezeichnet wurde');
    assert.deepEqual(requests, [], 'mitten in der Woche deckt das geladene Fenster die drei Tage schon');
  });
});

test('People on a desktop, then the phone width during a search: closing the search draws the agenda (#1062)', async () => {
  phone = false;
  await withWeek({ cursor: '2026-06-17' }, async () => {
    calendar.state.view = 'people';
    const page = mountPage();
    calendar.setSearchActiveForTest(true);
    try {
      phone = true;
      await calendar.onPhoneQueryChange();
      assert.equal(calendar.state.view, 'agenda', 'the phone does not offer People');
      assert.equal(page.label(), '', 'the running search keeps its place');
    } finally {
      calendar.setSearchActiveForTest(false);
    }
  });
});

// D1 (Critique 2026-10-16): die Suche ist das Feld im Kopf. Schliesst sie
// (gefundener Termin, Ansichtswechsel), leert sich das Feld mit - ein
// stehender Begriff ueber der wiederhergestellten Ansicht behauptete eine
// Suche, die nicht mehr laeuft - und der Loeschen-Knopf geht mit.
test('Suche schliessen: das Feld im Kopf leert sich, sein Loeschen-Knopf verschwindet', () => {
  const clear = { hidden: false };
  const input = {
    value: 'Arzt',
    closest: (sel) => (sel === '.page-search__control' ? { querySelector: () => clear } : null),
  };
  const container = { querySelector: (sel) => (sel === '#cal-search-input' ? input : null) };
  calendar.closeSearchForTest(/** @type {HTMLElement} */ (/** @type {unknown} */ (container)));
  assert.equal(input.value, '', 'das Feld ist leer');
  assert.equal(clear.hidden, true, 'der Loeschen-Knopf ist weg');
});

test('das Kuerzel f trifft das Suchfeld, das der Kalender rendert', async () => {
  // Seit die Kalendersuche ein Feld im Kopf ist (`renderPageSearch`,
  // `#cal-search-input`), gibt es den Knopf `#cal-search` nicht mehr. Der
  // Router klickte ihn per `?.click()` weiter an: `f` wechselte in den
  // Kalender und tat dann still nichts.
  // Der Router ist in Node nicht ladbar (er zieht die ganze Shell), also wird
  // seine f-Aktion gelesen; die Kalenderseite dagegen ZEICHNET ihren Kopf, und
  // gemessen wird, ob darin steht, was die Aktion sucht.
  const router = routerSource();
  const action = router.match(/key: 'f',[\s\S]*?\} \},/)?.[0] ?? '';
  const ids = [...action.matchAll(/querySelector\('#([\w-]+)'\)/g)].map((m) => m[1]);
  assert.ok(ids.length > 0, 'die f-Aktion sucht ein Element per ID');
  const head = calendar.toolbarHtml();
  for (const id of ids) {
    assert.ok(head.includes(`id="${id}"`), `#${id} rendert der Kalender nicht`);
  }
  assert.match(action, /\.focus\(\)/, 'das Feld bekommt den Fokus - mobil klappt die Lupe per :focus-within auf');
});

// Die geteilte Regel (layout.css, `.page-toolbar--period`) nimmt eingeklappt Titel und Siegel aus dem Bild. Eine
// Kopie davon in calendar.css lief schon einmal auseinander. Der Kalender ordnet eingeklappt nur seinen Zeitraum
// (Stepper samt Ort, Ansichtsmenue); alles andere sieht er in beiden Zustaenden gleich.
test('eingeklappt aendert calendar.css nur den Zeitraum des Kopfs, nie Titel, Siegel, Werkzeuge oder Aktionen', () => {
  const css = sheet('calendar.css');
  const head = (/** @type {string} */ more) => elementOf(`<header class="page-toolbar page-toolbar--wrap page-toolbar--period page-toolbar--period-title cal-toolbar page-toolbar--capped${more}"><span class="module-seal module-seal--head"></span>${calendar.toolbarHtml()}</header>`, 'header');
  const [open, folded] = [head(''), head(' is-collapsed')];
  const PROPS = ['display', 'visibility', 'opacity', 'clip-path', 'position', 'width', 'height', 'max-height', 'overflow', 'transform', 'font-size', 'order', 'flex', 'margin-block-start', 'padding-block-start', 'inset'];
  const own = new Set();
  for (const env of [PHONE, at(DESKTOP, { width: 834 }), DESKTOP]) {
    const [before, after] = [open, folded].map((root) => [root, ...root.descendants()]);
    assert.equal(before.length, after.length);
    before.forEach((el, i) => {
      const changed = PROPS.filter((prop) => css.value(el, prop, { env, state: hasState() }) !== css.value(after[i], prop, { env, state: hasState() }));
      if (!changed.length) return;
      assert.ok(after[i].closest('.page-toolbar__center'), `${env.viewport}px: .${el.getAttribute('class')} aendert ${changed}`);
      own.add(el);
    });
  }
  assert.ok(own.size >= 3, `Reichweite: der Zeitraum ordnet sich eingeklappt um (${own.size} Elemente)`);
});
