/**
 * Budget-UI-Verträge (UX/UI-Audit Budget-Modul).
 *
 * Pinnt die Invarianten der Audit-Fixes fest, damit sie nicht stillschweigend
 * zurückfallen: eine Quelle für Monatsnavigation/Neu-Aktion je Untertab, das
 * Datum neuer Einträge folgt dem angezeigten Monat, Tab-Leisten tragen echtes
 * ARIA, Charts haben Textalternativen, keine Farbliterale im JS (Textliterale: test-budget-page.js).
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { litDocument, markupOf, mountedMarkup, nodesMarkup } from './lit-markup.js';
import { readdirSync } from 'node:fs';
import { installMiniDom } from './mini-dom.js';
import { readFileSync } from './read-source.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r/g, '');

// Fuer den Verhaltenstest des Zeitraum-Kopfs (#1164) wird budget.js WIRKLICH
// geladen (Browser-Loader, siehe npm-Skript), statt nur als Text gelesen -
// geprueft werden gerendertes Markup und die echte Sync-Funktion. budget.js
// zieht am Modulkopf echte Browser-Module (u. a. das Custom Element
// category-manager.ts); der Minimal-Stub deckt genau deren Modul-Ladezeit ab,
// dasselbe Muster wie test-waste-ui.js/test-shopping-ux.js. Er steht VOR dem
// ersten Top-Level-await: unter Node 22 beginnen registrierte Tests dort schon
// zu laufen, und alles, was sie brauchen, muss dann initialisiert sein.
global.HTMLElement = class HTMLElement {};
global.customElements = { define() {}, get() { return undefined; } };
global.window = { matchMedia: () => ({ matches: false }), addEventListener() {}, yuvomi: {} };
global.document = {
  getElementById: () => null,
  createElement: () => Object.assign(new global.HTMLElement(), {
    style: {}, setAttribute() {}, appendChild() {}, addEventListener() {},
    classList: { add() {}, remove() {}, toggle() {} },
  }),
  addEventListener() {},
  documentElement: { lang: 'de' },
};
global.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const { budgetDoor: budgetUi } = await import('./budget-door.js');
const { todayKey } = await import('../public/shared/date.ts');

// --------------------------------------------------------
// Monatsnavigation und Neu-Aktion je Untertab
// --------------------------------------------------------

// Fake-Knopf mit einer echten (Set-gestuetzten) classList und einem
// `inert`-Feld - genug DOM-Oberflaeche, um `.is-current` und `inert` wie im
// echten Browser zu pruefen, ohne eine ganze DOM-Bibliothek zu laden.
function fakeResetButton() {
  const classes = new Set();
  return {
    inert: false,
    classList: {
      toggle(cls, force) { if (force) classes.add(cls); else classes.delete(cls); },
      contains(cls) { return classes.has(cls); },
    },
  };
}

// #1164: EIN Positions- und EINE Sichtbarkeitsregel fuer den Zeitraum-Reset.
// Verhaltensgetrieben: geprueft werden der GERENDERTE Kopf und die echte
// Sync-Funktion, nicht der Quelltext.
//
// PR #1200 Review, Blocking 1: `hidden` loeste in `display: none` auf und nahm
// die Box aus dem Fluss - das Nachbar-Label (`flex: 1`) wuchs dann in den frei
// gewordenen Platz und "›" ruckte um die Knopfbreite, sobald der Reset
// erschien/verschwand (gemessen 11/11 im Budget ueber 33 Layouts, das
// schlimmste der drei Module). Ersetzt durch `.is-current` (visibility, Box
// bleibt im Fluss) + `inert` (Zeiger/Fokus/A11y-Baum). Dieser Test pinnt jetzt
// GENAU DIESEN Mechanismus fest: eine Rueckkehr zu `hidden` (oder ein
// Vergessen von `inert`) faellt hier durch.
test('Zeitraum-Kopf: zurueck, Wert, vor - dahinter „Aktuell", per .is-current+inert verborgen im aktuellen Zeitraum (#1164, #1200)', () => {
  // (a) Reihenfolge im gerenderten Markup: der Reset steht HINTER dem Stepper.
  const ids = [...budgetUi.monthNav().matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(
    ids,
    ['budget-prev', 'budget-label', 'budget-next', 'budget-today', 'budget-range-slot', 'budget-range-trigger', 'budget-range-value', 'budget-range-menu', 'budget-period-note'],
    'erwartet zurueck, Wert, vor, Reset, die Wahl des Bereichs (R24) und den Kontexttext-Slot'
  );

  // (b) Sichtbarkeit: im aktuellen Monat bzw. auf dem heutigen Berichts-Anker
  // traegt der Reset `.is-current` und `inert`, behaelt aber sein Element (der
  // Slot bleibt reserviert, "›"/"‹" wandern nicht).
  const btn = fakeResetButton();
  const prevBtn = fakeResetButton();
  const root = {
    querySelector: (sel) => (sel === '#budget-today' ? btn : sel === '#budget-prev' ? prevBtn : null),
  };
  const zuvor = {
    activeTab: budgetUi.state.activeTab,
    month: budgetUi.state.month,
    reportAnchor: budgetUi.state.reportAnchor,
    range: budgetUi.state.range,
    reportRangeFrom: budgetUi.state.reportRangeFrom,
    reportRangeTo: budgetUi.state.reportRangeTo,
  };
  try {
    budgetUi.state.activeTab = 'budget';
    budgetUi.state.month = budgetUi.currentMonth();
    budgetUi.syncCurrentButton(root);
    assert.equal(btn.classList.contains('is-current'), true, 'im aktuellen Monat muss der Reset .is-current tragen');
    assert.equal(btn.inert, true, 'im aktuellen Monat muss der Reset inert sein');
    budgetUi.state.month = '2030-06';
    budgetUi.syncCurrentButton(root);
    assert.equal(btn.classList.contains('is-current'), false, 'in einem anderen Monat darf der Reset nicht .is-current sein');
    assert.equal(btn.inert, false, 'in einem anderen Monat darf der Reset nicht inert sein');

    // Berichte rechnen per CONTAINMENT (Befund 4), nicht Ankergleichheit: ein
    // Anker auf dem Monatsersten zeigt trotzdem "aktuell", solange der
    // angezeigte Monat den heutigen Tag enthaelt.
    budgetUi.state.activeTab = 'reports';
    budgetUi.state.range = 'month';
    budgetUi.state.reportAnchor = '2030-06-01';
    budgetUi.syncCurrentButton(root);
    assert.equal(btn.classList.contains('is-current'), false, 'Berichte/Monat: ein fremder Monat zeigt den Reset');
    budgetUi.state.reportAnchor = budgetUi.currentMonth() + '-01';
    budgetUi.syncCurrentButton(root);
    assert.equal(
      btn.classList.contains('is-current'), true,
      'Berichte/Monat: der Anker auf dem Monatsersten des LAUFENDEN Monats muss trotzdem als aktuell gelten (Befund 4 - Ankergleichheit versagte hier)'
    );

    budgetUi.state.range = 'year';
    budgetUi.state.reportAnchor = '2030-06-15';
    budgetUi.syncCurrentButton(root);
    assert.equal(btn.classList.contains('is-current'), false, 'Berichte/Jahr: ein fremdes Jahr zeigt den Reset');
    budgetUi.state.reportAnchor = todayKey();
    budgetUi.syncCurrentButton(root);
    assert.equal(btn.classList.contains('is-current'), true, 'Berichte/Jahr: das laufende Jahr verbirgt den Reset');

    budgetUi.state.range = 'week';
    budgetUi.state.reportAnchor = todayKey();
    budgetUi.state.reportRangeFrom = '2020-01-06';
    budgetUi.state.reportRangeTo = '2020-01-12';
    budgetUi.syncCurrentButton(root);
    assert.equal(
      btn.classList.contains('is-current'), false,
      'Berichte/Woche: eine gemeldete Serverwoche, die heute nicht enthaelt, zeigt den Reset'
    );
    budgetUi.state.reportRangeFrom = todayKey();
    budgetUi.state.reportRangeTo = todayKey();
    budgetUi.syncCurrentButton(root);
    assert.equal(
      btn.classList.contains('is-current'), true,
      'Berichte/Woche: enthaelt die gemeldete Serverwoche heute, ist der Reset verborgen'
    );

    // Und der Tab-Block behaelt das letzte Wort: ohne Monatsnavigation bleibt
    // der Reset verborgen, egal welcher Monat eingestellt ist.
    budgetUi.state.activeTab = 'accounts';
    budgetUi.state.month = '2030-06';
    btn.classList.toggle('is-current', false);
    btn.inert = false;
    budgetUi.syncCurrentButton(root);
    assert.equal(btn.classList.contains('is-current'), true, 'ohne Monatsnavigation bleibt der Reset .is-current');
    assert.equal(btn.inert, true, 'ohne Monatsnavigation bleibt der Reset inert');
  } finally {
    Object.assign(budgetUi.state, zuvor);
  }
});

// PR #1200 Review, Should-fix 3: Enter auf „Aktuell" laed den heutigen
// Zeitraum, macht den (fokussierten) Knopf damit selbst inert - ohne
// Gegenmassnahme faellt der Fokus auf `<body>`. syncCurrentButton() muss den
// Fokus VORHER auf den Vorherige-Periode-Pfeil legen.
test('syncCurrentButton() rettet den Fokus vor dem eigenen inert-Werden', () => {
  const btn = fakeResetButton();
  const prevBtn = fakeResetButton();
  const root = {
    querySelector: (sel) => (sel === '#budget-today' ? btn : sel === '#budget-prev' ? prevBtn : null),
  };
  const zuvor = { activeTab: budgetUi.state.activeTab, month: budgetUi.state.month };
  const zuvorDocument = global.document;
  try {
    global.document = { ...zuvorDocument, activeElement: btn };
    budgetUi.state.activeTab = 'budget';
    budgetUi.state.month = '2030-06'; // erst NICHT aktuell, Knopf ist sichtbar+fokussierbar
    budgetUi.syncCurrentButton(root);
    assert.equal(btn.inert, false);

    let fokussiert = false;
    prevBtn.focus = () => { fokussiert = true; global.document.activeElement = prevBtn; };
    budgetUi.state.month = budgetUi.currentMonth(); // jetzt wird der fokussierte Knopf aktuell
    budgetUi.syncCurrentButton(root);
    assert.equal(fokussiert, true, 'der Fokus muss vor dem inert-Werden auf den Vorherige-Pfeil wandern');
    assert.equal(btn.inert, true);
  } finally {
    Object.assign(budgetUi.state, zuvor);
    global.document = zuvorDocument;
  }
});

// Minimales Fake-Element fuer Knoten, die `updateTabs()` neben dem Reset
// noch anfasst (#budget-body, #budget-prev/-next/-label, #budget-period-note):
// `hidden`, `textContent`, `setAttribute`, eine leere `querySelector()`.
function fakeToolbarElement() {
  return {
    hidden: false,
    textContent: '',
    setAttribute() {},
    querySelector() { return null; },
  };
}

// PR #1200 Review Runde 3, Nice-to-have 1: der bisherige Test las
// `updateTabs()` als QUELLTEXT (Regex auf den Funktionskoerper) - ein
// `if (false) syncCurrentButton();` im echten Render-Pfad blieb gruen,
// solange der String noch irgendwo im Funktionskoerper stand. Dieser Test
// laesst den ECHTEN Render-Pfad laufen: `updateTabsForTest()` setzt den
// Modul-internen Container auf einen Test-Container und ruft `updateTabs()`
// unveraendert auf; geprueft wird das SICHTBARE ERGEBNIS am echten
// `#budget-today`-Knoten, nicht der Quelltext.
test('updateTabs() verdrahtet syncCurrentButton() wirklich in den Render-Pfad', () => {
  const todayBtn = fakeResetButton();
  const testContainer = {
    classList: { toggle() {} },
    querySelector(sel) {
      if (sel === '#budget-today') return todayBtn;
      return fakeToolbarElement();
    },
  };
  const zuvorTab = budgetUi.state.activeTab;
  const zuvorMonth = budgetUi.state.month;
  try {
    budgetUi.state.activeTab = 'budget'; // TAB_CAPS['budget']: month: true
    budgetUi.state.month = budgetUi.currentMonth(); // aktueller Monat -> is-current
    budgetUi.updateTabsForTest(testContainer);
    assert.equal(todayBtn.classList.contains('is-current'), true,
      'updateTabs() muss syncCurrentButton() wirklich aufrufen - der Reset traegt im aktuellen Monat sonst kein .is-current');
  } finally {
    budgetUi.state.activeTab = zuvorTab;
    budgetUi.state.month = zuvorMonth;
  }
});

// --------------------------------------------------------
// Datum neuer Einträge
// --------------------------------------------------------

// Neue Eintraege landen im angezeigten Monat: als Verhalten in test:budget-dialogs
// ("angezeigten Monat der Liste") und, fuer den Zeitraum der Statistik, in
// test:budget-stats-page (#1775).

// Auswahl-Leisten (Rolle, Zustand, Pfeiltasten, .segmented): als Verhalten in
// test:budget-page (die der Seite) und test:budget-dialogs (die der Dialoge).

// --------------------------------------------------------
// Charts: Textalternative, Palette, Achsen
// --------------------------------------------------------

// Palette, Farbabstaende, Kontrast und Schraffur: test:chart-palette.

// Hard Constraints, keine Literale: als Regel ueber jeden gezeichneten Reiter in
// test:budget-page ("keine Literale").

// Kaskade der Reiter: test:budget-cascade und test:budget-embedded-tabs. Betragsfelder: test:budget-money-fields,
// Lint MONEY-NUMBER, MONEY-FORMAT, DECIMAL-SWAP.

// --------------------------------------------------------
// Zustand, Fokus, Ladewahrnehmung
// --------------------------------------------------------

test('Filterzustand überlebt den Modulwechsel nicht', () => {
  // `state` ist ein Modul-Singleton: ohne Reset zeigt das Budget beim nächsten
  // Besuch noch den Kontoauszug von damals.
  //
  // #1593: Dieser Test las bis dahin nur den Quelltext von render() nach vier
  // Zuweisungen ab - und war gruen, waehrend der Zustaendigen-Filter den
  // Seitenwechsel ueberlebte (gemessen: 23 Buchungen, Filter gesetzt, Seite
  // verlassen und zurueck, 1 Buchung). Jetzt laeuft der Reset als Programm, und
  // die Liste der Filter kommt aus dem Zustand selbst: ein neuer Filter, den
  // der Reset nicht kennt, faellt hier auf.
  const dirty = {
    accountFilterId: 7, accountFilterFrom: 'accounts', responsibleFilterId: 3, responsibleFilterCachedName: 'Clara',
    loanFilterId: 9, loanStatusFilter: 'paid', accountsShowArchived: true, categoryFilter: 'housing',
    subcategoryFilter: { category: 'housing', key: 'rent_mortgage' }
  };
  const target = { ...dirty, activeTab: 'loans', month: '2026-03', groupByResponsible: true };
  budgetUi.resetSessionFilters(target);
  assert.deepEqual(target, {
    accountFilterId: null, accountFilterFrom: null, responsibleFilterId: null, responsibleFilterCachedName: '',
    loanFilterId: null, loanStatusFilter: 'active', accountsShowArchived: false,
    categoryFilter: null, subcategoryFilter: null,
    // Bleibt bewusst: der Reiter, der Monat (render setzt ihn selbst) und die
    // Gruppierung, die eine gespeicherte Anzeige-Einstellung ist.
    activeTab: 'loans', month: '2026-03', groupByResponsible: true,
  });
  // Die Liste wird danach wieder ganz gezeigt - gemessen an der Funktion, die
  // die Buchungen fuer die Liste auswaehlt.
  const entries = [
    { id: 1, responsible_users: [{ id: 3, display_name: 'Clara' }] },
    { id: 2, responsible_users: [] },
  ];
  const before = { ...budgetUi.state };
  try {
    Object.assign(budgetUi.state, { entries, responsibleFilterId: 3, responsibleFilterCachedName: 'Clara' });
    assert.deepEqual(budgetUi.visibleEntries().map((e) => e.id), [1], 'Vorbedingung: der Filter kuerzt die Liste');
    budgetUi.resetSessionFilters(budgetUi.state);
    assert.deepEqual(budgetUi.visibleEntries().map((e) => e.id), [1, 2]);
  } finally { Object.assign(budgetUi.state, before); }
  // Jeder Filter des Zustands ist gefuehrt: was im Zustand "Filter" heisst,
  // setzt der Reset zurueck.
  const inState = Object.keys(budgetUi.state).filter((key) => /Filter/.test(key));
  assert.ok(inState.length >= 4, `Vorbedingung: Filter im Zustand gefunden (${inState})`);
  const probe = Object.fromEntries(inState.map((key) => [key, 'gesetzt']));
  budgetUi.resetSessionFilters(probe);
  assert.deepEqual(inState.filter((key) => probe[key] === 'gesetzt'), [], 'ein Filter ueberlebt das Betreten der Seite');
  // Dass render() ihn beim Betreten ruft, misst test:budget-page an der echten Seite.
});

test('Einzelkategorie- und Unterkategoriefilter stimmen mit Liste und Status überein', async () => {
  const state = budgetUi.state;
  const previous = { ...state };
  const previousApi = globalThis.__apiStub;
  try {
    Object.assign(state, {
      month: '2026-06', currency: 'EUR', ledgerQuery: '', ledgerResults: null,
      categoryFilter: 'transport', subcategoryFilter: { category: 'transport', key: 'fuel' },
      accountFilterId: null, responsibleFilterId: null, groupByResponsible: false,
      meta: {
        expenseCategories: [
          { key: 'transport', name: 'Transport' },
          { key: 'food', name: 'Food' },
        ],
        incomeCategories: [],
        subcategories: { transport: [{ key: 'fuel', name: 'Fuel' }] },
      },
      entries: [
        { id: 1, title: 'Fuel', amount: -40, date: '2026-06-03', category: 'transport', subcategory: 'fuel' },
        { id: 2, title: 'Bus', amount: -10, date: '2026-06-04', category: 'transport', subcategory: 'tickets', is_pending: true },
        { id: 3, title: 'Groceries', amount: -20, date: '2026-06-05', category: 'food', subcategory: 'groceries' },
        { id: 4, title: 'Private details', amount: -15, date: '2026-06-06', category: '__private__', details_hidden: true },
      ],
    });

    assert.deepEqual(budgetUi.visibleEntries().map((entry) => entry.id), [1]);
    assert.match(budgetUi.renderEntries(), /Fuel/);
    assert.match(budgetUi.budgetChip(), /budget\.catTransport › budget\.subcatFuel/);
    assert.doesNotMatch(budgetUi.renderEntries(), /Groceries|Private details/);

    state.subcategoryFilter = null;
    assert.deepEqual(budgetUi.visibleEntries().map((entry) => entry.id), [1, 2]);
    assert.match(budgetUi.ledgerStatusText(), /2/);
    assert.match(budgetUi.ledgerStatusText(), /40,00/);
    assert.doesNotMatch(budgetUi.ledgerStatusText(), /50,00/);
    const page = uebersicht({
      currency: 'EUR', categoryFilter: 'transport', subcategoryFilter: null,
      entries: state.entries,
    });
    assert.match(page, /id="budget-ledger-status"[^>]*role="status"[^>]*>budget\.ledgerFilterSummary/);
    assert.match(page, /budget\.ledgerFilterSummary[^<]*40,00/);

    state.categoryFilter = '__private__';
    assert.deepEqual(budgetUi.visibleEntries().map((entry) => entry.id), [4]);
    assert.match(budgetUi.renderEntries(), /budget\.maskedEntryTitle/);
    assert.doesNotMatch(budgetUi.renderEntries(), /Private details/);

    state.month = '2026-07';
    globalThis.__apiStub = {
      get: async (url) => {
        if (url.startsWith('/budget?month=')) return { data: [
          { id: 5, title: 'July fuel', amount: -25, date: '2026-07-03', category: 'transport', subcategory: 'fuel' },
        ] };
        if (url.startsWith('/budget/summary')) return { data: { income: 0, expenses: -25, balance: -25, byCategory: [], pending: { count: 0 } } };
        return { data: { loans: [], summary: {} } };
      },
    };
    state.categoryFilter = 'transport';
    state.subcategoryFilter = { category: 'transport', key: 'fuel' };
    await budgetUi.loadMonthForTest('2026-07');
    assert.equal(state.month, '2026-07');
    assert.equal(state.categoryFilter, 'transport', 'Monatswechsel behaelt den aktiven Filter');
    assert.deepEqual(budgetUi.visibleEntries().map((entry) => entry.id), [5]);

    state.categoryFilter = 'housing';
    const restoreDom = installMiniDom();
    try {
      assert.match(budgetUi.renderEntries(), /data-clear-budget-filters/);
      state.categoryFilter = null;
      state.subcategoryFilter = null;
      state.responsibleFilterId = 42;
      state.responsibleFilterCachedName = 'Mara';
      assert.match(budgetUi.renderEntries(), /Mara/);
      assert.match(budgetUi.renderEntries(), /data-clear-budget-filters/);
    } finally {
      restoreDom();
    }
  } finally {
    Object.assign(state, previous);
    globalThis.__apiStub = previousApi;
  }
});

test('#1593: Kategorie- und Unterkategoriefilter lassen sich per zweitem Tipp aufheben', () => {
  const state = budgetUi.state;
  const previous = { ...state };
  const restoreDom = installMiniDom();
  const previousMatchMedia = global.window.matchMedia;
  const body = {
    ownerDocument: litDocument,
    replaceChildren() {},
    insertAdjacentHTML() {},
    setAttribute() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
  const container = {
    querySelector(selector) { return selector === '#budget-body' ? body : null; },
    querySelectorAll() { return []; },
    classList: { toggle() {} },
  };
  try {
    Object.assign(state, {
      activeTab: 'budget', loadError: null, month: '2026-06', currency: 'EUR',
      entries: [], categoryFilter: null, subcategoryFilter: null,
      responsibleFilterId: null, accountFilterId: null, groupByResponsible: false,
      summary: { income: 0, expenses: 0, balance: 0, byCategory: [], pending: { count: 0 } },
    });
    global.window.matchMedia = () => ({ matches: false });

    budgetUi.toggleCategoryFilterForTest(container, 'transport');
    assert.equal(state.categoryFilter, 'transport');
    budgetUi.toggleSubcategoryFilterForTest(container, 'transport', 'fuel');
    assert.deepEqual(state.subcategoryFilter, { category: 'transport', key: 'fuel' });
    budgetUi.toggleSubcategoryFilterForTest(container, 'transport', 'fuel');
    assert.equal(state.subcategoryFilter, null, 'zweiter Tipp hebt die Unterkategorie auf');
    assert.equal(state.categoryFilter, 'transport');

    budgetUi.toggleSubcategoryFilterForTest(container, 'transport', 'fuel');
    budgetUi.toggleCategoryFilterForTest(container, 'transport');
    assert.equal(state.categoryFilter, null, 'zweiter Tipp hebt die Kategorie auf');
    assert.equal(state.subcategoryFilter, null, 'die Unterkategorie faellt mit');

    budgetUi.toggleCategoryFilterForTest(container, 'transport');
    budgetUi.toggleCategoryFilterForTest(container, 'food');
    assert.equal(state.categoryFilter, 'food', 'eine andere Kategorie ersetzt die erste');
  } finally {
    Object.assign(state, previous);
    global.window.matchMedia = previousMatchMedia;
    restoreDom();
  }
});

test('Chip und Leerzustand benennen "Ohne Unterkategorie"', () => {
  const state = budgetUi.state;
  const previous = { ...state };
  const restoreDom = installMiniDom();
  try {
    Object.assign(state, {
      month: '2026-06', currency: 'EUR', ledgerQuery: '', ledgerResults: null,
      categoryFilter: 'transport', subcategoryFilter: { category: 'transport', key: '' },
      accountFilterId: null, responsibleFilterId: null, groupByResponsible: false,
      meta: {
        expenseCategories: [{ key: 'transport', name: 'Transport' }],
        incomeCategories: [],
        subcategories: { transport: [{ key: 'fuel', name: 'Fuel' }] },
      },
      entries: [{ id: 1, title: 'Fuel', amount: -40, date: '2026-06-03', category: 'transport', subcategory: 'fuel' }],
    });
    const chip = budgetUi.budgetChip();
    assert.equal((chip.match(/budget\.catTransport › budget\.withoutSubcategory/g) ?? []).length, 2, 'Beschriftung und aria-label');
    assert.doesNotMatch(chip, /› ["<]/);
    assert.match(budgetUi.renderEntries(), /budget\.withoutSubcategory/);
  } finally {
    Object.assign(state, previous);
    restoreDom();
  }
});

test('Filter leeren baut die volle Liste neu und setzt mobil den Fokus dorthin', () => {
  const state = budgetUi.state;
  const previous = { ...state };
  const restoreDom = installMiniDom();
  const previousMatchMedia = global.window.matchMedia;
  let html = '';
  let focused = false;
  let scrolled = false;
  const heading = { focus() { focused = true; } };
  const listSection = { scrollIntoView() { scrolled = true; } };
  const body = {
    ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { html = nodesMarkup(n); },
    insertAdjacentHTML(_position, value) { html = value; },
    setAttribute() {},
    querySelector(selector) {
      if (selector === '.budget-list-header__title') return heading;
      if (selector === '.budget-list-section') return listSection;
      return null;
    },
    querySelectorAll() { return []; },
  };
  const container = {
    querySelector(selector) { return selector === '#budget-body' ? body : null; },
    querySelectorAll() { return []; },
    classList: { toggle() {} },
  };
  try {
    Object.assign(state, {
      activeTab: 'budget', loadError: null, month: '2026-06', currency: 'EUR',
      entries: [{ id: 1, title: 'Fuel', amount: -40, date: '2026-06-03', category: 'transport', subcategory: 'fuel' }],
      summary: { income: 0, expenses: -40, balance: -40, byCategory: [], pending: { count: 0 } },
      categoryFilter: 'transport', subcategoryFilter: { category: 'transport', key: 'fuel' },
      responsibleFilterId: null, accountFilterId: null, groupByResponsible: false,
      loanFilterId: 9, loanStatusFilter: 'paid', accountsShowArchived: true,
    });
    global.window.matchMedia = () => ({ matches: true });
    budgetUi.clearBudgetFiltersForTest(container);

    assert.equal(state.categoryFilter, null);
    assert.equal(state.subcategoryFilter, null);
    assert.equal(state.loanFilterId, 9, 'der Darlehensfilter gehoert zu einem anderen Reiter');
    assert.equal(state.loanStatusFilter, 'paid');
    assert.equal(state.accountsShowArchived, true);
    assert.match(html, /Fuel/);
    assert.equal(focused, true);
    assert.equal(scrolled, true);
  } finally {
    Object.assign(state, previous);
    global.window.matchMedia = previousMatchMedia;
    restoreDom();
  }
});

test('Kategorieauswahl behaelt am Desktop den Fokus auf dem Balken', () => {
  const previousMatchMedia = global.window.matchMedia;
  let focused = false;
  const categoryButton = {
    dataset: { categoryFilter: 'transport' },
    focus() { focused = true; },
  };
  const body = {
    clientWidth: 1200,
    querySelector() { return null; },
    querySelectorAll() { return [categoryButton]; },
  };
  const container = { querySelector() { return body; } };
  try {
    global.window.matchMedia = () => ({ matches: false });
    budgetUi.focusFilterResultForTest(container, { category: 'transport' });
    assert.equal(focused, true);
  } finally {
    global.window.matchMedia = previousMatchMedia;
  }
});

// Folge zu #1728: eine Kategorie mit Einnahmen UND Ausgaben steht in beiden
// Bloecken. Der Filter wirkt ueber beide Richtungen (visibleEntries prueft nur
// `entry.category`), also sind zwei gedrueckte Balken die Wahrheit - aber der
// Fokus gehoert dem Balken, der getippt wurde, nicht dem ersten Treffer.
function mixedCategoryHarness({ width }) {
  let html = '';
  const focused = [];
  let scrolled = false;
  const heading = { focus() { focused.push('heading'); } };
  const listSection = { scrollIntoView() { scrolled = true; } };
  // Die Balken aus dem ZULETZT gerenderten Markup - wie querySelectorAll nach
  // renderBody(): die Knoepfe von vor dem Tipp gibt es dann nicht mehr.
  const bars = () => [...html.matchAll(/<button\b[^>]*data-category-filter="([^"]*)"[^>]*>/g)].map((m) => {
    const kind = m[0].match(/data-category-kind="([^"]*)"/)?.[1];
    const bar = {
      dataset: { categoryFilter: m[1], ...(kind ? { categoryKind: kind } : {}) },
      pressed: m[0].match(/aria-pressed="([^"]*)"/)?.[1],
      // Die Stelle im Dokument: welcher Balken, nicht nur welche Kategorie.
      focus() { focused.push(bars.last.indexOf(bar)); },
    };
    return bar;
  });
  const body = {
    clientWidth: width,
    ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { html = nodesMarkup(n); },
    insertAdjacentHTML(_position, value) { html += value; },
    setAttribute() {},
    contains() { return true; },
    querySelector(selector) {
      if (selector === '.budget-list-header__title') return heading;
      if (selector === '.budget-list-section') return listSection;
      return null;
    },
    querySelectorAll(selector) {
      if (selector !== 'button[data-category-filter]') return [];
      bars.last = bars();
      return bars.last;
    },
  };
  const container = {
    querySelector(selector) { return selector === '#budget-body' ? body : null; },
    querySelectorAll() { return []; },
    classList: { toggle() {} },
  };
  /** Ein Tipp auf den n-ten Balken der Kategorie, durch die echte Delegation. */
  const tap = (category, index) => {
    const all = bars();
    const bar = all.filter((b) => b.dataset.categoryFilter === category)[index];
    assert.ok(bar, `Balken ${index} von ${category} fehlt`);
    bar.position = all.indexOf(bar);
    budgetUi.budgetBodyClickForTest(container, {
      target: { closest: (selector) => (selector === 'button[data-category-filter]' ? bar : null) },
    });
    return bar;
  };
  return { container, bars, tap, focused, get scrolled() { return scrolled; }, get html() { return html; } };
}

const MIXED_STATE = {
  activeTab: 'budget', loadError: null, month: '2026-06', currency: 'EUR',
  entries: [
    { id: 1, title: 'Refund', amount: 50, date: '2026-06-02', category: 'other' },
    { id: 2, title: 'Gift', amount: -20, date: '2026-06-03', category: 'other' },
    { id: 3, title: 'Fuel', amount: -40, date: '2026-06-04', category: 'transport' },
  ],
  summary: {
    income: 50, expenses: -60, balance: -10, pending: { count: 0 },
    byCategory: [
      { category: 'other', income: 50, expenses: -20, total: 30 },
      { category: 'transport', income: 0, expenses: -40, total: -40 },
    ],
  },
  categoryFilter: null, subcategoryFilter: null, responsibleFilterId: null,
  accountFilterId: null, groupByResponsible: false, ledgerQuery: '', ledgerResults: null,
  chartExpanded: true,
};

test('Kategorie in beiden Bloecken: der Filter gilt beiden Richtungen, also sind beide Balken gedrueckt', () => {
  const state = budgetUi.state;
  const previous = { ...state };
  const restoreDom = installMiniDom();
  try {
    Object.assign(state, MIXED_STATE);
    const h = mixedCategoryHarness({ width: 1200 });
    budgetUi.renderBodyForTest(h.container);
    const kinds = h.bars().filter((b) => b.dataset.categoryFilter === 'other').map((b) => b.dataset.categoryKind);
    assert.deepEqual([...kinds].sort(), ['expenses', 'income'], 'jeder Balken nennt seinen Block');

    h.tap('other', 1);
    assert.equal(state.categoryFilter, 'other');
    // Was gefiltert wird, entscheidet, was gedrueckt heisst: die Liste zeigt
    // Einnahme UND Ausgabe der Kategorie.
    assert.deepEqual(budgetUi.visibleEntries().map((entry) => entry.id), [1, 2]);
    const after = h.bars();
    assert.deepEqual(after.filter((b) => b.dataset.categoryFilter === 'other').map((b) => b.pressed), ['true', 'true']);
    assert.deepEqual(after.filter((b) => b.dataset.categoryFilter === 'transport').map((b) => b.pressed), ['false']);
  } finally {
    Object.assign(state, previous);
    restoreDom();
  }
});

test('Kategorie in beiden Bloecken: der Fokus bleibt auf dem getippten Balken, nicht auf dem ersten Treffer', () => {
  const state = budgetUi.state;
  const previous = { ...state };
  const restoreDom = installMiniDom();
  try {
    for (const index of [0, 1]) {
      Object.assign(state, MIXED_STATE);
      const h = mixedCategoryHarness({ width: 1200 });
      budgetUi.renderBodyForTest(h.container);
      const tapped = h.tap('other', index);
      assert.deepEqual(h.focused, [tapped.position], `Tipp auf Balken ${index}: an`);
      assert.equal(h.scrolled, false, 'zweispaltig springt nichts');
      // Der zweite Tipp hebt den Filter auf - der Fokus bleibt auch dann dort.
      const again = h.tap('other', index);
      assert.equal(state.categoryFilter, null);
      assert.equal(again.position, tapped.position);
      assert.deepEqual(h.focused, [tapped.position, tapped.position], `Tipp auf Balken ${index}: aus`);
    }
  } finally {
    Object.assign(state, previous);
    restoreDom();
  }
});

test('der Fokus nach dem Tipp folgt der Breite des Containers, nicht der des Fensters (#1593)', () => {
  const state = budgetUi.state;
  const previous = { ...state };
  const restoreDom = installMiniDom();
  const previousMatchMedia = global.window.matchMedia;
  try {
    // Breites Fenster, schmale Modulflaeche (Seitenleiste daneben): die Liste
    // steht UNTER den Balken, also Sprung zur Liste wie am Telefon.
    global.window.matchMedia = () => ({ matches: false });
    Object.assign(state, MIXED_STATE);
    const narrow = mixedCategoryHarness({ width: 900 });
    budgetUi.renderBodyForTest(narrow.container);
    narrow.tap('transport', 0);
    assert.deepEqual(narrow.focused, ['heading']);
    assert.equal(narrow.scrolled, true);

    // Umgekehrt: sagt das Fenster "schmal", die Flaeche aber hat zwei Spalten,
    // bleibt der Fokus auf dem Balken.
    global.window.matchMedia = () => ({ matches: true });
    Object.assign(state, MIXED_STATE);
    const wide = mixedCategoryHarness({ width: 960 });
    budgetUi.renderBodyForTest(wide.container);
    const bar = wide.tap('transport', 0);
    assert.deepEqual(wide.focused, [bar.position]);
    assert.equal(wide.scrolled, false);
  } finally {
    Object.assign(state, previous);
    global.window.matchMedia = previousMatchMedia;
    restoreDom();
  }
});

// --------------------------------------------------------
// Bestätigung vor der Buchung (#637)
// --------------------------------------------------------

test('die Bestätigungspflicht steht hinter „Weitere Angaben", vor „Wiederkehrend" und außerhalb des Serienblocks (#637, #2534)', (t) => {
  // Der Loader-Stub von advancedSection reicht Inhalt und Optionen an diesen Haken.
  const g = /** @type {any} */ (globalThis);
  g.__advancedSection = (/** @type {string} */ inner, /** @type {{ open?: boolean }} */ opts = {}) => `<details class="form-advanced"${opts.open ? ' open' : ''}>${inner}</details>`;
  t.after(() => { delete g.__advancedSection; });
  const neu = /** @type {any} */ (buchungsDialog({ mode: 'create' })).content;
  const fold = neu.indexOf('class="form-advanced"');
  const schalter = neu.indexOf('id="bm-confirm-first"');
  assert.ok(fold > 0 && schalter > fold, 'Schalter steht hinter „Weitere Angaben", nicht im Hauptbereich');
  assert.ok(schalter < neu.indexOf('id="bm-recurring"'), 'Schalter steht vor „Wiederkehrend"');
  const serienBlock = neu.slice(neu.indexOf('id="bm-recurrence-options"'), neu.indexOf('</div>', neu.indexOf('id="bm-virtual"')));
  assert.ok(!serienBlock.includes('bm-confirm-first'), 'Schalter ist für Einzelbuchungen erreichbar, nicht im Serienblock versteckt');
  assert.doesNotMatch(neu, /id="bm-confirm-first"[^>]*checked/, 'neue Buchung ist nicht erwartet');

  const erwartet = /** @type {any} */ (buchungsDialog({ mode: 'edit', entry: { id: 5, title: 'Handwerker', amount: -120, category: 'housing', subcategory: 'rent', date: '2026-06-10', is_recurring: 0, is_pending: 1 } })).content;
  assert.match(erwartet, /id="bm-confirm-first"[^>]*checked/, 'erwartete Einzelbuchung öffnet mit gesetztem Schalter');
  assert.match(erwartet, /<details class="form-advanced"[^>]*\bopen\b/, 'ein gesetzter Schalter steht nicht hinter einem geschlossenen Riegel');
  assert.match(erwartet, /id="bm-confirm-first-hint"[^>]*>[^<]*confirmFirstHintSingle|Diese Buchung wartet/, 'Einzelbuchung trägt den Einzel-Hinweis');

  const serie = /** @type {any} */ (buchungsDialog({ mode: 'edit', entry: { id: 6, title: 'Strom', amount: -80, category: 'housing', subcategory: 'rent', date: '2026-06-10', is_recurring: 1, recurrence_confirm: 1, is_pending: 0 } })).content;
  assert.match(serie, /id="bm-confirm-first"[^>]*checked/, 'Serie mit Bestätigungspflicht öffnet mit gesetztem Schalter');
  assert.doesNotMatch(serie, /confirmFirstHintSingle|Diese Buchung wartet/, 'Serie trägt den Serien-Hinweis');

  const rate = /** @type {any} */ (buchungsDialog({ mode: 'edit', entry: { id: 7, title: 'Rate', amount: -100, category: 'housing', subcategory: 'rent', date: '2026-06-10', is_recurring: 0, is_pending: 0, loan_payment_id: 3 } })).content;
  assert.match(rate, /<div class="form-group" hidden>\s*<div[^>]*>[\s\S]{0,400}id="bm-confirm-first"/, 'Darlehensrate zeigt den Schalter nicht');
});

// --------------------------------------------------------
// Rate eines Darlehens im Eintrags-Dialog (#638/#859)
// --------------------------------------------------------

test('der Typ-Umschalter nimmt bei einer Darlehensrate keine Eingabe entgegen', () => {
  // Ob eine Rate Einnahme oder Ausgabe ist, entscheidet die Richtung des Darlehens.
  // Der Server bucht danach und würde eine hier gewählte Umkehr still zurückdrehen -
  // ein Umschalter, der scheinbar etwas ändert und dann überstimmt wird, ist die
  // schlechtere Hälfte von beidem.
  // Seit R8 (H3) baut eine Schleife die Typ-Segmente: gemessen am ERZEUGTEN
  // Markup einer Rate, nicht an der Schreibweise im Quelltext.
  const rate = buchungsDialog({ mode: 'edit', entry: { id: 3, title: 'Rate', amount: -250, category: 'housing', subcategory: 'rent', date: '2026-06-01', loan_id: 9 } }).content;
  const buttons = [...rate.matchAll(/<button\b[^>]*id="type-(?:expense|income)"[^>]*>/g)].map((m) => m[0]);
  assert.equal(buttons.length, 2, 'die beiden Typ-Schalter sind nicht mehr auffindbar');
  for (const btn of buttons) {
    assert.match(btn, /\sdisabled[\s>]/, `${btn.slice(0, 60)} ist bei einer Darlehensrate weiter bedienbar`);
  }
  assert.ok(rate.includes('budget.loanPaymentTypeLocked'), 'die Sperre bleibt unerklärt');
  const frei = buchungsDialog({ mode: 'edit', entry: { id: 4, title: 'REWE', amount: -40, category: 'food', subcategory: 'groceries', date: '2026-06-03' } }).content;
  assert.doesNotMatch(frei.match(/<div class="segmented budget-type-toggle"[\s\S]*?<\/div>/)?.[0] ?? 'disabled', /\sdisabled[\s>]/,
    'Gegenprobe: ohne Rate ist der Typ bedienbar');
});

/**
 * "Alle zukuenftigen" aus einem Vorkommen schickt keinen Rhythmus (#1546).
 *
 * Das Formular eines Vorkommens ist mit dessen Zeile vorbelegt: is_recurring 0,
 * monatlich, alle 1, nicht virtuell. Genau dieser Body beendete die Serie
 * (gemessen im Browser, test:budget-series-edit-browser). Hier als Programm:
 * occurrenceSeriesBody() bekommt den Body, den der Dialog baut.
 */
test('occurrenceSeriesBody: kein Rhythmus, kein Datum, nur Geaendertes (#1546)', () => {
  const entry = {
    id: 4, recurrence_parent_id: 1, is_recurring: 0, title: 'Miete', amount: -900,
    category: 'housing', subcategory: 'rent_mortgage', account_id: 7, visibility: 'shared',
    responsible_users: [{ id: 2 }, { id: 3 }],
  };
  const dialogBody = {
    title: 'Miete neu', amount: -900, category: 'housing', subcategory: 'rent_mortgage', date: '2026-09-05',
    is_recurring: 0, recurrence_interval: 'monthly', recurrence_interval_count: 1,
    recurrence_virtual: 0, recurrence_confirm: 0, account_id: 7, responsible_user_ids: [3, 2],
  };
  assert.deepEqual(budgetUi.occurrenceSeriesBody(dialogBody, entry), { title: 'Miete neu' });

  const changed = budgetUi.occurrenceSeriesBody({ ...dialogBody, amount: -950, account_id: null, responsible_user_ids: [2], is_pending: 1 }, entry);
  assert.deepEqual(changed, { title: 'Miete neu', amount: -950, account_id: null, responsible_user_ids: [2] });
  for (const key of ['is_recurring', 'recurrence_interval', 'recurrence_interval_count', 'recurrence_virtual', 'recurrence_confirm', 'is_pending', 'date']) {
    assert.ok(!(key in changed), `${key} darf nie mit`);
  }
});

/**
 * #3558: ein Vorkommen kann eine eigene Kategorie tragen ("Nur dieser
 * Eintrag"), abweichend von der Serie. Aendert der Nutzer an so einem
 * Vorkommen nur die Subcategory, geht die Category mit - sonst prueft der
 * Server sie gegen die der Serie, die der Nutzer im Formular nie sah, und
 * lehnt ein gueltiges, nur nie gezeigtes Paar ab.
 */
test('occurrenceSeriesBody: eine geaenderte Subcategory nimmt die Category mit (#3558)', () => {
  const entry = {
    id: 4, recurrence_parent_id: 1, is_recurring: 0, title: 'Tanken', amount: -60,
    category: 'transport', subcategory: 'fuel', account_id: 7, visibility: 'shared',
    responsible_users: [],
  };
  const dialogBody = {
    title: 'Tanken', amount: -60, category: 'transport', subcategory: 'parking', date: '2026-09-05',
    is_recurring: 0, recurrence_interval: 'monthly', recurrence_interval_count: 1,
    recurrence_virtual: 0, recurrence_confirm: 0, account_id: 7, responsible_user_ids: [],
  };
  const changed = budgetUi.occurrenceSeriesBody(dialogBody, entry);
  assert.deepEqual(changed, { category: 'transport', subcategory: 'parking' },
    'category geht mit, obwohl nur subcategory sich geaendert hat');
});

/**
 * Hat die Kategorie genau eine Unterkategorie, waehlt das Formular sie vor, auch
 * wenn die Buchung keine traegt. Das ist keine Aenderung: als solche nahm sie die
 * alte Kategorie der Buchung mit und drehte eine inzwischen umkategorisierte
 * Serie bei einer reinen Titelaenderung zurueck (Codex zu #3581).
 */
test('die vorgewaehlte einzige Unterkategorie ist keine Aenderung der Serie (#3558)', () => {
  const entry = {
    id: 4, recurrence_parent_id: 1, is_recurring: 0, title: 'Verein', amount: -30, date: '2026-09-05',
    category: 'club', subcategory: '', account_id: 7, visibility: 'shared', responsible_users: [],
  };
  const rhythm = {
    is_recurring: 1, recurrence_interval: 'monthly', recurrence_interval_count: 1,
    recurrence_virtual: 0, recurrence_confirm: 0,
  };
  const dialogBody = {
    title: 'Verein neu', amount: -30, category: 'club', subcategory: 'fee', date: '2026-09-05',
    ...rhythm, account_id: 7, responsible_user_ids: [],
  };
  const anchor = { ...entry, id: 1, recurrence_parent_id: null, is_recurring: 1 };
  assert.deepEqual(budgetUi.occurrenceSeriesBody(dialogBody, entry, 'fee'), { title: 'Verein neu' });
  assert.deepEqual(budgetUi.anchorSeriesBody(dialogBody, anchor, 'fee'), { title: 'Verein neu', ...rhythm });

  // Eine echte Wahl nimmt weiter beide Felder mit - auch die einer Unterkategorie,
  // die erst im offenen Dialog angelegt wurde (beim Oeffnen stand dort nichts).
  const pair = { title: 'Verein neu', category: 'club', subcategory: 'fee' };
  assert.deepEqual(budgetUi.occurrenceSeriesBody(dialogBody, entry, ''), pair);
  assert.deepEqual(budgetUi.occurrenceSeriesBody(dialogBody, entry, 'other'), pair);
  assert.deepEqual(budgetUi.anchorSeriesBody(dialogBody, anchor, ''), { ...pair, ...rhythm });
});

test('anchorSeriesBody: Rhythmus mit, Werte nur geaendert, Betrag gegen den gezeigten (#1035)', () => {
  // Nach "alle kuenftigen" an einem Vorkommen haelt die Definition andere
  // Werte als die gebuchte erste Buchung, mit deren Werten das Formular
  // vorbelegt ist. Unveraendert mitgeschickt, drehten sie die Serie zurueck.
  const anchor = {
    id: 1, recurrence_parent_id: null, is_recurring: 1, title: 'Versicherung', amount: -100,
    recurrence_virtual: 1, recurrence_full_amount: -1200, category: 'housing', subcategory: 'insurance',
    account_id: 7, visibility: 'shared', responsible_users: [{ id: 2 }], date: '2026-01-15',
  };
  const dialogBody = {
    title: 'Versicherung', amount: -1200, category: 'housing', subcategory: 'insurance', date: '2026-01-15',
    is_recurring: 1, recurrence_interval: 'yearly', recurrence_interval_count: 1,
    recurrence_virtual: 1, recurrence_confirm: 0, account_id: 7, responsible_user_ids: [2],
  };
  assert.deepEqual(budgetUi.anchorSeriesBody(dialogBody, anchor), {
    is_recurring: 1, recurrence_interval: 'yearly', recurrence_interval_count: 1,
    recurrence_virtual: 1, recurrence_confirm: 0,
  }, 'der Periodenbetrag im Formular ist unveraendert, obwohl amount den Monatsanteil haelt');
  const changed = budgetUi.anchorSeriesBody({ ...dialogBody, title: 'Haftpflicht', amount: -1320 }, anchor);
  assert.equal(changed.title, 'Haftpflicht');
  assert.equal(changed.amount, -1320);
  assert.ok(!('date' in changed), 'das Datum gehoert der Buchung');
  assert.ok(!('start_date' in changed), 'ein unveraendertes Datum verlegt den Starttag nicht');
});

test('anchorSeriesBody: ein geaendertes Datum geht als start_date mit, nie als date (#1545)', () => {
  // Nach einer Einzelkorrektur ("abgebucht am 6., nicht am 5.") traegt die
  // erste Buchung den 6., die Serie startet weiter am 5. Das Formular zeigt
  // den 6. - unveraendert darf es den Starttag nicht mitnehmen, sonst
  // verschoebe "nur den Titel aendern" das Raster der ganzen Serie.
  const anchor = {
    id: 1, recurrence_parent_id: null, is_recurring: 1, title: 'Miete', amount: -900, date: '2020-01-06',
    category: 'housing', subcategory: 'rent_mortgage', account_id: 7, visibility: 'shared', responsible_users: [],
  };
  const dialogBody = {
    title: 'Miete', amount: -900, category: 'housing', subcategory: 'rent_mortgage', date: '2020-01-06',
    is_recurring: 1, recurrence_interval: 'monthly', recurrence_interval_count: 1,
    recurrence_virtual: 0, recurrence_confirm: 0, account_id: 7, responsible_user_ids: [],
  };
  assert.ok(!('start_date' in budgetUi.anchorSeriesBody({ ...dialogBody, title: 'Kaltmiete' }, anchor)));
  const moved = budgetUi.anchorSeriesBody({ ...dialogBody, date: '2020-01-07' }, anchor);
  assert.equal(moved.start_date, '2020-01-07');
  assert.ok(!('date' in moved), 'das Datum der Buchung bleibt ihr eigenes');
  // Ein Vorkommen verlegt den Starttag nie - wie den Rhythmus (#1546).
  const occurrence = { ...anchor, id: 4, recurrence_parent_id: 1, is_recurring: 0, date: '2026-09-06' };
  assert.ok(!('start_date' in budgetUi.occurrenceSeriesBody({ ...dialogBody, date: '2026-09-09' }, occurrence)));
});

test('#1742: der Dialog zeigt das gespeicherte Enddatum vorbelegt, und changedSeriesBody laesst es unveraendert aus dem Body', () => {
  // Review-Befund: der API-Test prueft, dass eine Zeile mit series_end_date
  // ausgeliefert wird - nicht, dass der Dialog sie damit vorbelegt und ein
  // unveraendertes Enddatum beim Speichern aussen vor laesst (wie Titel,
  // Betrag und jedes andere Feld in changedSeriesBody).
  const anchor = {
    id: 1, recurrence_parent_id: null, is_recurring: 1, title: 'Mitgliedschaft', amount: -30,
    category: 'subscriptions', subcategory: '', account_id: null, visibility: 'shared',
    responsible_users: [], date: '2099-02-01', series_end_date: '2099-12-01',
  };
  const { content } = buchungsDialog({ mode: 'edit', entry: anchor }, { month: '2099-12' });
  assert.match(content, /<yuvomi-datepicker type="date" id="bm-end-date" value="2099-12-01">/,
    'das gespeicherte Enddatum steht im Feld, nicht leer');

  // changedSeriesBody() (ueber occurrenceSeriesBody) liest `entry.series_end_date`
  // als Vergleichswert - ein unveraendertes Enddatum geht nicht mit, wie jedes
  // andere Feld, das im Formular dem Bestand gleicht.
  const occurrence = { ...anchor, id: 4, recurrence_parent_id: 1, is_recurring: 0 };
  const dialogBody = {
    title: 'Mitgliedschaft', amount: -30, category: 'subscriptions', subcategory: '', date: '2099-03-01',
    is_recurring: 0, recurrence_interval: 'monthly', recurrence_interval_count: 1,
    recurrence_virtual: 0, recurrence_confirm: 0, account_id: null, responsible_user_ids: [],
    end_date: '2099-12-01',
  };
  assert.deepEqual(budgetUi.occurrenceSeriesBody(dialogBody, occurrence), {},
    'ein unveraendertes end_date geht nicht mit');
  const changed = budgetUi.occurrenceSeriesBody({ ...dialogBody, end_date: '2099-06-01' }, occurrence);
  assert.deepEqual(changed, { end_date: '2099-06-01' }, 'ein geaendertes end_date geht mit');
});

// --------------------------------------------------------
// Mobil: Inhalt ueber den Falz (Critique 2026-09-25, Schritt 2)
// --------------------------------------------------------

/* DER BUDGETKOPF KLAPPT WIE DER KALENDER GANZ EIN. Mit dem blossen
 * Inline-Schnitt blieb der Titel auf seiner Zeile (Monatsstepper fuellt sie
 * mobil), der Kollaps sparte 14px (170 -> 156). Die Regel steht geteilt in
 * layout.css an `.page-toolbar--period`; ohne die Klasse gilt sie nicht. */
/* ZWEI SKALEN (Critique 2026-09-25, P2): eine gemeinsame Skala liess das
 * Gehalt die Ausgaben auf 2-68px druecken. Geprueft wird am gerenderten
 * Markup: die groesste AUSGABE fuellt ihre Bahn, egal wie gross das Gehalt ist,
 * und jede Richtung steht in einem eigenen, benannten Block. */
const kategorien = () => [
  { category: 'salary', income: 5050, expenses: 0, total: 5050 },
  { category: 'housing', income: 0, expenses: -1620.99, total: -1620.99 },
  { category: 'benefits', income: 500, expenses: 0, total: 500 },
  { category: 'food', income: 0, expenses: -482.75, total: -482.75 },
  { category: 'health', income: 0, expenses: -371.4, total: -371.4 },
  { category: 'leisure', income: 0, expenses: -234.98, total: -234.98 },
];
const scalesIn = (html, kind) => {
  const block = html.match(new RegExp(`<section class="budget-chart-block budget-chart-block--${kind}[\\s\\S]*?</section>`));
  assert.ok(block, `Block ${kind} fehlt`);
  return [...block[0].matchAll(/--bar-scale:([\d.]+)/g)].map((m) => Number(m[1]));
};

test('Kategorie-Diagramm: Einnahmen und Ausgaben je nach EIGENEM Maximum', () => {
  const html = budgetUi.renderCategoryBars(kategorien());
  const expenses = scalesIn(html, 'expenses');
  const income = scalesIn(html, 'income');
  assert.deepEqual(expenses.length, 4);
  assert.equal(expenses[0], 1, 'die groesste Ausgabe fuellt ihre Bahn - das Gehalt setzt nicht mehr die Skala');
  assert.equal(income[0], 1);
  assert.equal(income[1], Number((500 / 5050).toFixed(4)), 'innerhalb des Blocks bleibt der Anteil ehrlich');
  assert.equal(expenses[3], Number((234.98 / 1620.99).toFixed(4)));
  assert.match(html, /<h3 class="budget-chart-block__title" id="budget-chart-expenses-title">/,
    'die Richtung steht als Text im Gruppenlabel des Blocks');
  assert.match(html, /aria-labelledby="budget-chart-income-title"/);
  // Eine Kategorie mit Ein- UND Ausgaben steht in beiden Bloecken mit ihrer
  // eigenen Summe, nicht mit dem Saldo.
  const both = budgetUi.categoryBlocks([{ category: 'misc', income: 50, expenses: -200, total: -150 }]);
  assert.deepEqual(both.expenses.map((r) => r.amount), [-200]);
  assert.deepEqual(both.income.map((r) => r.amount), [50]);
  const summary = budgetUi.chartSummary(kategorien());
  assert.match(summary, /^budget\.expenses: /, 'die Textalternative spricht je Block');
  assert.match(summary, /\. budget\.income: /);
});

/* EIN WERKZEUG-MENUE: Kategorien verwalten, CSV und die Gruppierung standen
 * als bis zu drei beschriftete Knoepfe im Listenkopf und brachen mobil um
 * (124px). Jetzt ein Knopf, die Werkzeuge im geteilten popover-menu. */
/* MOBIL GEHOERT DER PLATZ DEM HAUPTBUCH (Re-Critique 2026-09-27, M4 / A5
 * P2-5). Bei 390x844 stand die erste Buchung bei y=634: Bilanz-Titel, drei
 * Karten und das Top-3-Diagramm davor. Jetzt EIN Zeilentraeger (Saldo mit
 * Ein/Aus, „Alle Kategorien (N)"), dessen Zeilen Karten und Diagramm
 * aufklappen - gemessen y=342. Ab 640px bleibt alles beim Alten. */
// --------------------------------------------------------
// Betraege mit gleich breiten Ziffern (Critique 2026-09-25, Schritt 3)
// --------------------------------------------------------

// --------------------------------------------------------
// Critique 2026-09-25, Schritt 4: Aussage, Statistik, Kleinbefunde
// --------------------------------------------------------

/** Laesst den echten Render-Pfad der Uebersicht laufen und gibt ihr Markup zurueck. */
function uebersicht(extra = {}) {
  const vorher = { ...budgetUi.state };
  Object.assign(budgetUi.state, {
    activeTab: 'budget', loadError: null, prevSummary: null, entries: [],
    summary: { income: 0, expenses: 0, balance: 0, byCategory: [], pending: { count: 0 } },
    responsibleFilterId: null, groupByResponsible: false, accountFilterId: null, expensesOnly: false,
    ...extra,
  });
  let html = '';
  const body = {
    ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { html = nodesMarkup(n); },
    insertAdjacentHTML(_pos, markup) { html += markup; },
    setAttribute() {}, querySelector: () => null,
  };
  const container = {
    querySelector: (sel) => (sel === '#budget-body' ? body : null),
    querySelectorAll: () => [],
    classList: { toggle() {} },
  };
  try {
    budgetUi.renderBodyForTest(container);
  } finally {
    Object.assign(budgetUi.state, vorher);
  }
  return html;
}

const monthKey = (offset) => {
  const [y, m] = todayKey().split('-').map(Number);
  const d = new Date(y, m - 1 + offset, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const zeile = (over = {}) => ({
  id: 41, title: 'Miete', amount: -950, date: `${monthKey(0)}-01`, category: 'housing',
  account_id: null, is_recurring: 0, attachments: [], is_pending: 0, responsible_users: [], ...over,
});
const summe = { income: 3000, expenses: -950, balance: 2050, byCategory: [], pending: { count: 0 } };

test('the transfer summary is conditional and stays outside the balance card grid', () => {
  for (const expensesOnly of [false, true]) {
    const base = { entries: [zeile()], summary: { ...summe, transfers: 0 }, expensesOnly };
    assert.doesNotMatch(uebersicht(base), /budget-transfer-summary/);
    const html = uebersicht({ ...base, summary: { ...summe, transfers: 120 } });
    assert.match(html, /class="metric-card budget-transfer-summary"/);
    const balance = html.indexOf('budget-balance-card');
    const transfers = html.indexOf('budget-transfer-summary');
    assert.ok(transfers > html.indexOf('class="metric-grid'));
    if (!expensesOnly) assert.ok(balance > 0 && balance < transfers);
    else assert.equal(balance, -1);
  }
});

test('#2207: filtered to one account, the transfer card shows incoming and outgoing apart', () => {
  const at = (html) => html.slice(html.indexOf('budget-transfer-summary'));
  // Ohne Kontofilter: eine Zahl wie bisher, kein Eingang/Ausgang.
  const unfiltered = uebersicht({ entries: [zeile()], summary: { ...summe, transfers: 120 } });
  assert.match(unfiltered, /class="metric-card budget-transfer-summary"/);
  assert.doesNotMatch(unfiltered, /summaryTransfersIn|budget-transfer-summary__flow/);
  // Gefiltert, nur eingehend: die Karte erscheint trotz transfers = 0.
  const nurEin = uebersicht({ entries: [zeile()], accountFilterId: 7, summary: { ...summe, transfers: 0, transfers_in: 500 } });
  assert.match(nurEin, /class="metric-card budget-transfer-summary budget-transfer-summary--split"/);
  // Beide Richtungen getrennt, Eingang vor Ausgang, mit Vorzeichen.
  const beide = at(uebersicht({ entries: [zeile()], accountFilterId: 7, summary: { ...summe, transfers: 200, transfers_in: 500 } }));
  const ein = beide.indexOf('summaryTransfersIn');
  const aus = beide.indexOf('summaryTransfersOut');
  assert.ok(ein > 0 && ein < aus, beide);
  assert.match(beide.slice(ein, aus), /\+\D*500/);
  assert.match(beide.slice(aus), /[-−]\D*200/);
  // Gefiltert ohne Umbuchung: keine Karte.
  assert.doesNotMatch(uebersicht({ entries: [zeile()], accountFilterId: 7, summary: { ...summe, transfers: 0, transfers_in: 0 } }), /budget-transfer-summary/);
});

test('transfer ledger rows are marked and show source to destination with a neutral amount', () => {
  const html = uebersicht({ entries: [zeile({ transfer_entry_id: 42, transfer_account_id: 2, account_id: 1 })],
    accounts: [{ id: 1, name: '<Checking>' }, { id: 2, name: 'Savings' }], summary: { ...summe, transfers: 950 } });
  assert.match(html, /budget-badge--transfer/);
  assert.match(html, /<bdi>&lt;Checking&gt;<\/bdi>\s*<span class="budget-transfer-route__arrow" aria-hidden="true">→<\/span>\s*<bdi>Savings<\/bdi>/);
  assert.match(html, /aria-label="[^"]*budget\.typeTransfer, /);
  assert.match(html, /budget-entry__amount--transfer/);
  assert.doesNotMatch(html, /budget-entry__amount--(?:income|expenses)/);
});

test('Darlehen: hoechstens ein Primaerknopf - die Rate buchen ist sekundaer', () => {
  const card = budgetUi.renderLoanCard({
    id: 1, title: 'Auto', borrower: 'Mike', direction: 'lent', paid_amount: 200, total_amount: 1200,
    remaining_amount: 1000, paid_installments: 1, installment_count: 6, next_due_month: monthKey(1), currency: 'EUR',
  });
  assert.match(card, /data-action="loan-pay"/);
  assert.doesNotMatch(card, /btn--primary/, 'drei Darlehen zeigten drei violette Primaerknoepfe');
});

/**
 * Abo-Zeile: die Metaangaben ueberdecken den Betrag nie (Re-Critique 2026-09-25).
 * Die Zeile steht NEBEN dem Betrag - die Textspalte darf schrumpfen, der Betrag
 * nicht. Mit `white-space: nowrap` an jeder Metaangabe war „24.09.2026 · 2 Tage
 * ueberfaellig" EIN unzerbrechliches Stueck: breiter als die Textspalte (390px,
 * de) ragte es 6px unter den Betrag. Die Regel: keine Angabe in der Metazeile ist
 * unzerbrechlich, Datum und Relativangabe sind getrennte Einheiten in einem
 * umbrechenden Traeger - die Zeile bricht ZWISCHEN ihnen um, und eine Einheit,
 * die allein breiter ist als die Spalte, bricht in sich statt zu ueberlaufen.
 * Der Ueberfaellig-Hinweis ist eine Warnung und wird nie abgeschnitten.
 */
/* R19 (Critique 2026-10-16 P2 mobil): DIE BUDGET-LISTEN KAPPEN SCHMAL NICHT
 * MEHR, WAS SIE UNTERSCHEIDET. Darlehen: jede Rate hiess "Darlehensrueckzahlu..."
 * (32 gekappte Texte). Abos: die Beschreibung hatte hinter dem Namen 40-60px.
 * Plan: "Koerperpflege / Gesun..." und "Freizeit und Unterhalt...". */
test('R19: loanRowTitle nennt den Partner, bei geteiltem Partner den Namen, ohne Partner den Namen', () => {
  const sparkasse = { id: 1, title: 'Baufinanzierung', borrower: 'Sparkasse', installment_count: 312, direction: 'borrowed' };
  const mike = { id: 2, title: 'Darlehen an Mike', borrower: 'Onkel Mike', installment_count: 6 };
  const auto = { id: 3, title: 'Autokredit', borrower: 'sparkasse ', installment_count: 48, direction: 'borrowed' };
  assert.equal(budgetUi.loanRowTitle(sparkasse, [sparkasse, mike]), 'Sparkasse', 'der Gegenpartner ist der Titel');
  assert.equal(budgetUi.loanRowTitle(sparkasse, [sparkasse, mike, auto]), 'Baufinanzierung',
    'teilen zwei Darlehen den Partner, unterscheidet sie ihr Name');
  assert.equal(budgetUi.loanRowTitle({ id: 4, title: 'Privat', borrower: '' }, []), 'Privat', 'ohne Partner der Name des Darlehens');
  // Zeile, Meta-Zeile und Umbruch der Rate misst test:budget-overview an der gezeichneten Seite.
});

/**
 * Ein abgeschlossenes Abo hat keine Faelligkeit (#2009). Der Abschluss rueckt
 * `next_payment_date` auf die Zahlung NACH der letzten vor, damit eine
 * Reaktivierung den bezahlten Tag nicht noch einmal bucht. Dieses Datum kommt
 * nie, solange das Abo abgeschlossen ist - Karte und Leseansicht zeigen es
 * deshalb nicht als „in 30 Tagen"; die Ende-Zeile sagt „Abgeschlossen am".
 * Ein laufendes Abo zeigt seine Faelligkeit weiter.
 */
test('Abo-Zeile: ein abgeschlossenes Abo zeigt keine naechste Zahlung', async () => {
  const { __test: abos } = /** @type {any} */ (await import('../public/pages/subscriptions/index.ts'));
  const sub = (/** @type {any} */ extra) => ({
    id: 8, name: 'Kurs', description: '', amount: 10, currency: 'EUR', monthly_base: 10,
    next_payment_date: '2099-02-15', billing_cycle: 'monthly', cycle_interval: 1, reminder_days: 3,
    end_type: 'after_count', occurrence_count: 1, occurrences_done: 1, ...extra,
  });
  const completed = sub({ status: 'completed', enabled: false, completed_at: '2099-01-15T08:00:00Z', occurrences_remaining: 0 });
  const active = sub({ status: 'active', enabled: true, completed_at: null, occurrence_count: 3, occurrences_remaining: 2 });
  const nextRow = (/** @type {any} */ s) => abos.subscriptionReadSections(s).find((/** @type {any} */ row) => row.label === 'subscriptions.detailNextPaymentLabel');

  const doneCard = markupOf(abos.renderCard(completed));
  assert.doesNotMatch(doneCard, /subscription-card__due/, 'abgeschlossen: keine Faelligkeit auf der Karte');
  assert.doesNotMatch(doneCard, /subscriptions\.dueInDays/, 'abgeschlossen: kein „in N Tagen"');
  assert.match(doneCard, /subscriptions\.completedOn/, 'die Ende-Zeile sagt, wann es endete');
  assert.equal(nextRow(completed).value, '', 'abgeschlossen: die Leseansicht laesst die naechste Zahlung weg');

  // #2011: auch keine naechste ZAHLUNG und keine Erinnerung - der Server lehnt
  // "Bezahlt" ab, syncReminder hat die Erinnerung entfernt. Weder Knopf noch
  // Wischpanel noch Erinnerungs-Chip; die Leseansicht laesst die Zeile weg.
  const reminderRow = (/** @type {any} */ s) => abos.subscriptionReadSections(s).find((/** @type {any} */ row) => row.label === 'subscriptions.reminderDaysLabel');
  assert.doesNotMatch(doneCard, /data-action="renew"/, 'abgeschlossen: kein Bezahlt-Knopf');
  assert.doesNotMatch(doneCard, /swipe-reveal--done/, 'abgeschlossen: kein Bezahlt-Panel der Wischgeste');
  assert.doesNotMatch(doneCard, /subscriptions\.reminderMeta|subscriptions\.noReminder|data-lucide="bell/, 'abgeschlossen: kein Erinnerungs-Chip');
  assert.match(doneCard, /swipe-reveal--delete/, 'Loeschen per Geste bleibt');
  assert.equal(reminderRow(completed).value, '', 'abgeschlossen: die Leseansicht laesst die Erinnerung weg');

  const liveCard = markupOf(abos.renderCard(active));
  assert.match(liveCard, /data-action="renew"/, 'laufend: der Bezahlt-Knopf bleibt');
  assert.match(liveCard, /swipe-reveal--done/, 'laufend: das Bezahlt-Panel bleibt');
  // Seit R24 (G4-Budget-P3-2) steht die Erinnerung nur in der Zeile, wenn sie
  // vom Standard (3 Tage) abweicht; das Leseblatt nennt sie immer.
  assert.equal(active.reminder_days ?? 3, 3);
  assert.doesNotMatch(liveCard, /subscriptions\.reminderMeta/, 'laufend mit Standard-Erinnerung: kein Chip in jeder Zeile');
  assert.match(markupOf(abos.renderCard({ ...active, reminder_days: 7 })), /subscriptions\.reminderMeta/, 'eine abweichende Frist steht in der Zeile');
  assert.match(markupOf(abos.renderCard({ ...active, reminder_enabled: false })), /subscriptions\.noReminder/, 'eine ausgeschaltete ebenso');
  assert.notEqual(reminderRow(active).value, '', 'laufend: die Leseansicht nennt die Erinnerung');
  assert.match(liveCard, /subscription-card__due/, 'laufend: die Faelligkeit bleibt');
  // 2099 ist weiter als ein Monat: die grobe Stufe statt "in N Tagen" (R23 S11).
  assert.doesNotMatch(liveCard, /subscriptions\.dueInDays/);
  assert.notEqual(nextRow(active).value, '', 'laufend: die Leseansicht nennt die naechste Zahlung');

  // Der Bearbeiten-Dialog zeigt das Datum weiter - es ist der Tag, an dem ein
  // wieder aufgenommenes Abo weiterlaeuft. Damit es dort nicht wie eine
  // angekuendigte Zahlung wirkt, sagt ein Hinweis am Feld, wann es gilt
  // (Review-Runde 1 zu #2010). Nur am abgeschlossenen Abo.
  const dialog = (s) => {
    const vorher = globalThis.__openModal;
    let letzte = null;
    globalThis.__openModal = (o) => { letzte = o; };
    try { abos.openSubscriptionModal(s); } finally { globalThis.__openModal = vorher; }
    // Der Dialog zeichnet mit lit-html (`mount`, PR 2).
    return letzte ? mountedMarkup(letzte) : '';
  };
  const field = (html) => html.slice(html.indexOf('id="subscription-next-date"'), html.indexOf('id="subscription-reminder"'));
  const doneField = field(dialog(completed));
  assert.match(doneField, /value="2099-02-15"/, 'abgeschlossen: der Dialog bietet das naechste Datum an');
  assert.match(doneField, /<p class="form-hint"[^>]*>subscriptions\.nextPaymentCompletedHint<\/p>/, 'abgeschlossen: der Hinweis steht am Feld');
  assert.doesNotMatch(field(dialog(active)), /nextPaymentCompletedHint/, 'laufend: kein Hinweis');
  assert.doesNotMatch(dialog(null), /nextPaymentCompletedHint/, 'neu: kein Hinweis');
});

test('R16: der unterste Achsenwert sitzt auf seiner Linie statt in der Zeile der X-Beschriftung', async () => {
  const { chartGridMarkup, CHART } = await import('../public/utils/chart.ts');
  const ticks = [...chartGridMarkup(0, 6000, (v) => String(v), CHART, 3).matchAll(/<text[^>]*class="chart__axis chart__axis--y"[^>]*>/g)].map((m) => m[0]);
  assert.equal(ticks.length, 4);
  assert.match(ticks.at(-1), /dy="-0\.6em"/, 'der Grundwert ist um eine halbe Schrifthoehe gehoben');
  for (const tick of ticks.slice(0, -1)) assert.doesNotMatch(tick, /dy=/, 'die uebrigen Werte bleiben mittig auf ihrer Linie');
});

// --------------------------------------------------------
// Runde 8 (Re-Critique 2026-09-27, A5): Zustaende, die luegen oder schweigen
// --------------------------------------------------------

/** Der Buchungsdialog als Markup - openModal ist im Loader ein Griff (__openModal). */
function buchungsDialog(opts, extraState = {}) {
  const vorher = globalThis.__openModal;
  const vorherState = { ...budgetUi.state };
  let letzte = null;
  // Seit Budget PR 2c zeichnet der Dialog per mount: `content` ist der gezeichnete Rumpf.
  globalThis.__openModal = (o) => { letzte = { ...o, content: mountedMarkup(o) }; };
  Object.assign(budgetUi.state, {
    month: '2026-06', accounts: [], members: [], budgetMode: 'shared',
    meta: {
      expenseCategories: [{ key: 'housing', name: 'Wohnen' }, { key: 'food', name: 'Essen' }],
      incomeCategories: [{ key: 'salary', name: 'Gehalt' }],
      subcategories: { housing: [{ key: 'rent', name: 'Miete' }], food: [{ key: 'groceries', name: 'Lebensmittel' }] },
    },
    ...extraState,
  });
  try { budgetUi.openBudgetModal(opts); } finally {
    Object.assign(budgetUi.state, vorherState);
    if (vorher === undefined) delete globalThis.__openModal; else globalThis.__openModal = vorher;
  }
  assert.ok(letzte?.content, 'der Buchungsdialog geht nicht auf');
  return letzte;
}

const typRadios = (content) => {
  const group = content.match(/<div class="segmented budget-type-toggle"[^>]*>/)?.[0];
  const radios = [...content.matchAll(/<button\b[^>]*\brole="radio"[^>]*>/g)].map((m) => m[0])
    .filter((b) => /id="type-/.test(b));
  const state = Object.fromEntries(radios.map((b) => [b.match(/data-tab-id="([^"]+)"/)?.[1], b.match(/aria-checked="([^"]+)"/)?.[1]]));
  return { group, radios, state };
};

test('Transfer is offered only with two accounts, including a requested initial transfer type', () => {
  for (const count of [0, 1, 2]) {
    const accounts = Array.from({ length: count }, (_, index) => ({ id: index + 1, name: 'Account' }));
    const dialog = buchungsDialog({ mode: 'create', initialType: 'transfer' }, { accounts });
    const radios = typRadios(dialog.content);
    assert.equal('transfer' in radios.state, count >= 2);
    assert.equal(radios.state[count >= 2 ? 'transfer' : 'expense'], 'true');
  }
  const archived = buchungsDialog({ mode: 'create', initialType: 'transfer' }, {
    accounts: [{ id: 1, name: 'Active' }, { id: 2, name: 'Archived', archived: 1 }],
  });
  assert.equal('transfer' in typRadios(archived.content).state, false, 'archived accounts cannot enable a new transfer');
});

test('der Budget-Tab steht in der Adresse, ohne neuen Verlaufseintrag (R8 H5, A5 P2-1)', () => {
  assert.equal(budgetUi.tabSearch('', 'loans'), '?tab=loans');
  assert.equal(budgetUi.tabSearch('?tab=subscriptions', 'loans'), '?tab=loans',
    'Einstieg ueber ?tab=subscriptions, Wechsel auf Darlehen: die Adresse zieht nach');
  assert.equal(budgetUi.tabSearch('?tab=split-expenses&group=4', 'split-expenses'), '?tab=split-expenses&group=4',
    'fremde Parameter bleiben stehen');

  const vorher = { location: globalThis.location, history: globalThis.history };
  const calls = [];
  globalThis.location = { pathname: '/budget', search: '?tab=subscriptions', hash: '' };
  globalThis.history = {
    state: { path: '/budget?tab=subscriptions', scroll: 3 },
    replaceState: (...args) => calls.push(['replace', ...args]),
    pushState: (...args) => calls.push(['push', ...args]),
  };
  try {
    budgetUi.writeTabToUrl('loans');
    assert.deepEqual(calls, [['replace', { path: '/budget?tab=loans', scroll: 3 }, '', '/budget?tab=loans']],
      'Tabwechsel ersetzt die Adresse (replaceState) und traegt den Pfad fuer popstate');
    calls.length = 0;
    globalThis.location.search = '?tab=loans';
    budgetUi.writeTabToUrl('loans');
    assert.equal(calls.length, 0, 'gleiche Adresse: kein Schreibvorgang');
  } finally {
    globalThis.location = vorher.location;
    globalThis.history = vorher.history;
  }
});

test('die Bilanz rechnet eine geloeschte Buchung sofort heraus und beim Undo wieder hinein (R8 H6, A5 P3)', () => {
  const summary = {
    month: '2026-06', income: 2000, expenses: -140.3, balance: 1859.7,
    byCategory: [
      { category: 'food', income: 0, expenses: -100.2, total: -100.2 },
      { category: 'leisure', income: 0, expenses: -40.1, total: -40.1 },
      { category: 'salary', income: 2000, expenses: 0, total: 2000 },
    ],
    pending: { count: 1, income: 0, expenses: -15 },
  };
  const kino = { id: 7, amount: -40.1, category: 'leisure', date: '2026-06-10', is_pending: 0 };
  const ohne = budgetUi.summaryWith(summary, [kino], -1);
  assert.equal(ohne.expenses, -100.2);
  assert.equal(ohne.balance, 1899.8);
  assert.equal(ohne.income, 2000);
  assert.deepEqual(ohne.byCategory.map((c) => c.category), ['food', 'salary'], 'die leere Kategorie faellt aus dem Diagramm');
  assert.equal(summary.expenses, -140.3, 'die Ausgangsbilanz bleibt unberuehrt (fuer das Undo)');

  const zurueck = budgetUi.summaryWith(ohne, [kino], 1);
  assert.equal(zurueck.expenses, -140.3);
  assert.equal(zurueck.balance, 1859.7);
  assert.deepEqual(zurueck.byCategory.find((c) => c.category === 'leisure'), { category: 'leisure', income: 0, expenses: -40.1, total: -40.1 });

  const offen = { id: 8, amount: -15, category: 'food', date: '2026-06-20', is_pending: 1 };
  const ohneOffen = budgetUi.summaryWith(summary, [offen], -1);
  assert.equal(ohneOffen.balance, 1859.7, 'eine offene Buchung zaehlt nicht in die Bilanz');
  assert.deepEqual(ohneOffen.pending, { count: 0, income: 0, expenses: 0 }, 'sie verlaesst den Offen-Hinweis');

  const andererMonat = budgetUi.summaryWith(summary, [{ ...kino, date: '2026-07-01' }], 1);
  assert.equal(andererMonat.balance, 1859.7, 'ein Undo nach dem Blaettern rechnet nicht in den falschen Monat');
});

// Codex an #1485: im Konto-Drilldown zeigte `state.entries` nur die Buchungen
// EINES Kontos, `state.summary` zaehlte alle - das Serien-Loeschen durfte dort
// nichts herausrechnen. Seit der Re-Critique 2026-10-17 folgt die Bilanz dem
// Kontofilter (`/budget/summary?...&account_id=`): Liste und Bilanz sprechen
// ueber dieselben Buchungen, und das sichtbare Vorkommen ist genau das, was die
// Bilanz des Kontos verliert. Gefahren wird die echte deleteEntrySeries mit
// gestubbtem Undo-Fenster und API.
test('Serie loeschen im Konto-Drilldown rechnet aus der Bilanz DES KONTOS heraus (Codex #1485, Re-Critique 2026-10-17)', async () => {
  const s = budgetUi.state;
  const zuvor = {
    month: s.month, entries: s.entries, summary: s.summary, prevSummary: s.prevSummary,
    loans: s.loans, accountFilterId: s.accountFilterId, activeTab: s.activeTab, budgetMode: s.budgetMode, accounts: s.accounts,
  };
  const hier = { id: 11, amount: -50, category: 'food', date: '2026-06-05', is_pending: 0, account_id: 3, recurrence_parent_id: 10 };
  const bilanz = () => ({
    month: '2026-06', income: 2000, expenses: -100, balance: 1900,
    byCategory: [
      { category: 'food', income: 0, expenses: -100, total: -100 },
      { category: 'salary', income: 2000, expenses: 0, total: 2000 },
    ],
  });
  // Die Bilanz von Konto 3: nur das eine Vorkommen.
  const kontoBilanz = () => ({
    month: '2026-06', income: 0, expenses: -50, balance: -50,
    byCategory: [{ category: 'food', income: 0, expenses: -50, total: -50 }],
  });
  const serverDanach = { month: '2026-06', income: 0, expenses: 0, balance: 0, byCategory: [] };
  let undo = null;
  const deletes = [];
  const gets = [];
  budgetUi.updateTabsForTest({ classList: { toggle() {} }, querySelector: () => null });
  globalThis.__undoStub = (opts) => { undo = opts; };
  globalThis.__apiStub = {
    delete: async (url) => { deletes.push(url); return { data: null }; },
    get: async (url) => {
      gets.push(url);
      if (url.startsWith('/budget/summary?month=2026-06')) return { data: serverDanach };
      if (url.startsWith('/budget/loans')) return { data: zuvor.loans };
      return { data: url.startsWith('/budget?') ? [] : null };
    },
  };
  try {
    Object.assign(s, { month: '2026-06', activeTab: 'budget', budgetMode: 'shared', accountFilterId: 3, entries: [hier], summary: kontoBilanz() });
    await budgetUi.deleteEntrySeries(11);
    assert.deepEqual(s.entries, [], 'die sichtbaren Vorkommen verlassen die Liste sofort');
    assert.equal(s.summary.expenses, 0, 'die Bilanz des Kontos verliert genau das sichtbare Vorkommen');
    assert.equal(s.summary.balance, 0);
    assert.ok(undo, 'das Undo-Fenster oeffnet sich');
    await undo.commit({ keepalive: false });
    assert.deepEqual(deletes, ['/budget/11/series']);
    const summaryGets = gets.filter((u) => u.startsWith('/budget/summary?'));
    assert.ok(summaryGets.length > 0, 'nach dem Loeschen kommt die Summary vom Server');
    assert.ok(summaryGets.every((u) => /[?&]account_id=3\b/.test(u)), `die Summary fragt nach dem gefilterten Konto: ${summaryGets.join(', ')}`);
    assert.deepEqual(s.summary, serverDanach);

    // Das Undo laedt neu, statt zu rechnen.
    gets.length = 0;
    Object.assign(s, { accountFilterId: 3, entries: [hier], summary: kontoBilanz() });
    undo = null;
    await budgetUi.deleteEntrySeries(11);
    await undo.restore();
    assert.ok(gets.some((u) => u.startsWith('/budget/summary?month=2026-06')), 'das Undo holt die Summary neu');

    // Ungefiltert zeigt die Liste alles, was die Bilanz zaehlt: sofort herausrechnen.
    const geschwister = { ...hier, id: 12, account_id: 4 };
    Object.assign(s, { accountFilterId: null, accounts: [{ id: 3 }, { id: 4 }], entries: [hier, geschwister], summary: bilanz() });
    await budgetUi.deleteEntrySeries(11);
    assert.equal(s.summary.expenses, 0, 'ungefiltert rechnet das Loeschen beide Vorkommen sofort heraus');
    assert.equal(s.summary.balance, 2000);
  } finally {
    delete globalThis.__undoStub;
    delete globalThis.__apiStub;
    Object.assign(s, zuvor);
  }
});

// #1544: die Serie haengt an ihrer ersten Buchung. "Nur dieser Eintrag" an
// genau dieser Buchung beendet deshalb die ganze Serie - die angelegten
// Vorkommen bleiben als Einzelbuchungen, kuenftige Monate bleiben leer. Das
// Verhalten bleibt; der Dialog sagt es, bevor die Wahl faellt. Gefahren wird
// das echte deleteEntry() bis zum Dialog und dort abgebrochen.
test('Loeschen der ersten Serienbuchung sagt, dass "nur dieser" die Serie beendet (#1544)', async () => {
  const s = budgetUi.state;
  const zuvor = { entries: s.entries, ledgerResults: s.ledgerResults };
  const vorherModal = globalThis.__openModal;
  const erste = { id: 10, title: 'Miete', amount: -800, date: '2026-07-05', is_recurring: 1, recurrence_parent_id: null };
  const vorkommen = { id: 11, title: 'Miete', amount: -800, date: '2026-08-05', is_recurring: 0, recurrence_parent_id: 10 };
  const beendet = { id: 12, title: 'Alt', amount: -5, date: '2026-06-01', is_recurring: 0, recurrence_parent_id: null };
  const dialoge = [];
  const dialogFuer = async (id) => {
    dialoge.length = 0;
    await budgetUi.deleteEntry(id);
    return dialoge[0];
  };
  globalThis.__openModal = (o) => {
    dialoge.push(o);
    o.onClose(); // abbrechen: nichts wird geloescht
  };
  try {
    Object.assign(s, { entries: [erste, vorkommen, beendet], ledgerResults: null });

    const amAnfang = await dialogFuer(10);
    assert.ok(amAnfang, 'die erste Buchung einer laufenden Serie fragt nach dem Umfang');
    const anfangMarkup = mountedMarkup(amAnfang);
    assert.match(anfangMarkup, /budget\.recurringDeleteFirstHint/, 'der Hinweis fehlt an der ersten Buchung');
    assert.ok(
      anfangMarkup.indexOf('budget.recurringDeleteFirstHint') < anfangMarkup.indexOf('id="rcs-this"'),
      'der Hinweis steht vor den Knoepfen',
    );

    const mittendrin = await dialogFuer(11);
    assert.ok(mittendrin, 'ein Vorkommen fragt nach dem Umfang');
    assert.doesNotMatch(mountedMarkup(mittendrin), /recurringDeleteFirstHint/, 'ein Vorkommen beendet die Serie nicht - kein Hinweis');

    assert.deepEqual(s.entries.map((e) => e.id), [10, 11, 12], 'abgebrochen bleibt jede Buchung');

    // Eine Buchung ohne laufende Serie geht ohne Frage ins Undo-Fenster.
    globalThis.__undoStub = () => {};
    assert.equal(await dialogFuer(12), undefined, 'eine Buchung ohne laufende Serie fragt gar nicht');
  } finally {
    delete globalThis.__undoStub;
    if (vorherModal === undefined) delete globalThis.__openModal; else globalThis.__openModal = vorherModal;
    Object.assign(s, zuvor);
  }
});

// #1790: die Rueckfrage beim Loeschen einer Umbuchung hing an `entry.is_recurring`.
// Ein Vorkommen traegt is_recurring = 0 - wer dort "Gesamte Serie" waehlte, wurde
// gefragt, ob er "beide Seiten dieser Umbuchung" loeschen wolle, und verlor die
// ganze Serie. Die Frage folgt dem gewaehlten Umfang. Gefahren wird das echte
// deleteEntry() bis zur Rueckfrage und dort abgebrochen.
test('Umbuchung loeschen: die Rueckfrage nennt den gewaehlten Umfang, nicht is_recurring (#1790)', async () => {
  const s = budgetUi.state;
  const zuvor = { entries: s.entries, ledgerResults: s.ledgerResults };
  const vorherModal = globalThis.__openModal;
  const anker = { id: 20, title: 'Sparen', amount: -100, date: '2026-07-01', is_recurring: 1, recurrence_parent_id: null, transfer_entry_id: 21 };
  const vorkommen = { id: 22, title: 'Sparen', amount: -100, date: '2026-08-01', is_recurring: 0, recurrence_parent_id: 20, transfer_entry_id: 23 };
  const einzeln = { id: 24, title: 'Bar', amount: -50, date: '2026-08-03', is_recurring: 0, recurrence_parent_id: null, transfer_entry_id: 25 };
  let wahl = null;
  const umfangDialoge = [];
  const fragen = [];
  const deletes = [];
  // Der Umfangsdialog: klickt den Knopf der Wahl, sobald er verdrahtet wird.
  globalThis.__openModal = (o) => {
    umfangDialoge.push(o);
    o.onSave({ querySelector: (sel) => (sel === `#rcs-${wahl}` ? { addEventListener: (_type, fn) => fn() } : null) });
  };
  globalThis.__confirmOverModal = (prompt) => { fragen.push(prompt); return false; };
  globalThis.__apiStub = { delete: async (url) => { deletes.push(url); return { data: null }; } };
  const frageFuer = async (id, umfang = null) => {
    wahl = umfang;
    umfangDialoge.length = 0;
    fragen.length = 0;
    await budgetUi.deleteEntry(id);
    return { umfang: umfangDialoge.length, frage: fragen[0] };
  };
  try {
    Object.assign(s, { entries: [anker, vorkommen, einzeln], ledgerResults: null });

    assert.deepEqual(await frageFuer(22, 'series'), { umfang: 1, frage: 'budget.transferDeleteSeriesConfirm' },
      'Vorkommen + "Gesamte Serie": die Frage nennt die Serie');
    assert.deepEqual(await frageFuer(22, 'this'), { umfang: 1, frage: 'budget.transferDeleteConfirm' },
      'Vorkommen + "Nur dieser": die Frage nennt beide Seiten dieser einen Umbuchung');
    assert.deepEqual(await frageFuer(20), { umfang: 0, frage: 'budget.transferDeleteSeriesConfirm' },
      'der Anker loescht die Serie ohne Umfangsdialog - die Frage nennt die Serie');
    assert.deepEqual(await frageFuer(24), { umfang: 0, frage: 'budget.transferDeleteConfirm' },
      'eine einzelne Umbuchung fragt nach beiden Seiten');
    assert.deepEqual(deletes, [], 'abgebrochen: nichts wird geloescht');
  } finally {
    delete globalThis.__confirmOverModal;
    delete globalThis.__apiStub;
    if (vorherModal === undefined) delete globalThis.__openModal; else globalThis.__openModal = vorherModal;
    Object.assign(s, zuvor);
  }
});

// --------------------------------------------------------
// Rot ist Warnung, nicht Grundton (Re-Critique 2026-09-27, C1)
// --------------------------------------------------------

// --------------------------------------------------------
// Suche im Hauptbuch (Re-Critique 2026-09-27, C6)
// --------------------------------------------------------

test('Treffer der Suche stehen mit vollem Datum, ein leeres Ergebnis nennt die Anfrage', async () => {
  // Der Leerzustand baut per DOM (emptyStateHTML) - eigene Mini-DOM, kein
  // Erbe aus frueheren Tests.
  const { installMiniDom } = await import('./mini-dom.js');
  const abraeumen = installMiniDom();
  const s = budgetUi.state;
  const vorher = { q: s.ledgerQuery, r: s.ledgerResults, e: s.ledgerError, entries: s.entries };
  try {
    s.entries = [];
    s.ledgerQuery = 'arzt';
    s.ledgerError = null;
    s.ledgerResults = [{ id: 71, title: 'Zahnarztrechnung', amount: -80, category: 'personal_health', date: '2033-02-03', account_id: null }];
    const html = budgetUi.renderEntries();
    assert.match(html, /data-id="71"/, 'der Treffer ist eine Zeile wie jede andere');
    assert.match(html, /2033/, 'Treffer aus anderen Monaten nennen das Jahr - "03.02." allein waere mehrdeutig');
    s.ledgerResults = [];
    const leer = budgetUi.renderEntries();
    // Der geteilte Leerzustand der Suche (R23): der Begriff als Chip, ein Weg zurueck.
    assert.match(leer, /empty-state__term-text">arzt</);
    assert.match(leer, /data-budget-reset-search/);
    assert.doesNotMatch(leer, /budget\.emptyTitle|empty-cta-budget/, 'kein leerer Monat, sondern keine Treffer');
    s.ledgerQuery = '';
    s.ledgerResults = null;
    assert.doesNotMatch(budgetUi.renderEntries(), /data-budget-reset-search/);
  } finally {
    s.ledgerQuery = vorher.q; s.ledgerResults = vorher.r; s.ledgerError = vorher.e; s.entries = vorher.entries;
    abraeumen();
  }
});

const { __test: abosGlance } = /** @type {any} */ (await import('../public/pages/subscriptions/index.ts'));

/* STATISTIK OHNE DOPPELUNG (R14 P8, A5 P2-8). „Nach Kategorie" (Balken, alle
 * Modulton) und „Ausgaben-Anteile" (Donut, sieben Serienfarben) nannten
 * dieselben Betraege nebeneinander in zwei Farbsystemen. Jetzt traegt jeder
 * Ausgabenbalken die Farbe SEINES Donut-Segments und seinen Anteil; die
 * Donut-Legende, die alles ein zweites Mal aufzaehlte, entfaellt. */
test('Statistik: Ausgabenbalken tragen Donut-Farbe und Anteil, keine zweite Legende (R14 P8)', async () => {
  const { __test: st } = await import('../public/pages/budget/stats.ts');
  // R19 (Critique 2026-10-16): die Farbe folgt der Stelle im Katalog, nicht
  // dem Rang im Zeitraum. Nur wer im selben Zeitraum dieselbe Farbe haette,
  // weicht auf die naechste freie aus; sind alle vergeben, die Sammelfarbe.
  const katalog = ['a', 'b', 'c', ...Array.from({ length: 8 }, (_, i) => `x${i}`)];
  const zeitraum = (bigB) => [
    { category: 'a', expenses: -100 }, { category: 'b', expenses: bigB ? -300 : -50 }, { category: 'c', expenses: 0, income: 50 },
    ...Array.from({ length: 8 }, (_, i) => ({ category: `x${i}`, expenses: -(10 - i) })),
  ];
  const farben = st.categoryColorIndex(zeitraum(true), katalog);
  assert.equal(farben.get('a'), 0, 'a steht im Katalog vorn und behaelt Serie 1, obwohl b mehr kostet');
  assert.equal(farben.get('b'), 1);
  assert.equal(farben.has('c'), false, 'ohne Ausgabe kein Segment');
  assert.equal(farben.get('x0'), 3, 'Katalogstelle 4');
  assert.equal(farben.get('x4'), 2, 'Stelle 8 haette Serie 1 (vergeben) - sie weicht auf die naechste freie aus');
  assert.equal(farben.get('x7'), -1, 'jenseits der Palette: die Sammelfarbe');
  const anders = st.categoryColorIndex(zeitraum(false), katalog);
  assert.equal(anders.get('a'), 0, 'ein anderer Monat, dieselbe Farbe');
  assert.equal(anders.get('b'), 1);
  // Balkenfarbe, Anteil und CSS am gezeichneten Balken: test:budget-stats-page.
});

/* DARLEHEN PER TASTATUR (Re-Critique 2026-09-28 R15 A5 P1-1). Die Karte
 * oeffnete ihren Bericht nur ueber einen Klick-Listener am <article> - ohne
 * tabindex und ohne Rolle. Bearbeiten und Loeschen stehen seit R14 P8 allein
 * in diesem Bericht, also kam Sam per Tastatur und Screenreader an beides nie
 * heran (WCAG 2.1.1). Jetzt ist der Titel ein <button> (Muster
 * `budget-account__main`) mit Chevron, der den Bericht oeffnet; die Karte
 * bleibt per Klick bedienbar. Gemessen am Markup UND an der Verdrahtung, als
 * Programm mit einem Stub-Wurzelknoten statt als Quelltext. */
// --------------------------------------------------------
// Darlehen anlegen: EINE Feldliste fuer beide Einstiege (#1648)
// --------------------------------------------------------
//
// Ein Darlehen entsteht an zwei Stellen: in der Uebersicht ueber "Neuer Eintrag"
// mit dem Typ "Kredit" (openBudgetModal) und im Darlehen-Tab (openLoanModal).
// Die Feldliste stand zweimal im Quelltext. "Bereits gezahlte Raten" (#813) kam
// nur in die zweite, der Vorschlag dazu wurde nur an der ersten verdrahtet -
// dort gab es das Feld nicht, die Verdrahtung kehrte sofort um, und ihr
// ReferenceError (`todayMonth` aus einem fremden Geltungsbereich) lief nie.
// Die Browser-Sonde test:budget-loan-dialogs-browser misst beide Dialoge am
// gerenderten Dokument, laeuft aber nicht in der CI; diese Tests und die beiden
// Einstiege in test:budget-dialogs halten dieselbe Regel in `npm test`.

test('#1648: die Feldliste traegt "Bereits gezahlte Raten" bei der Neuanlage, nicht beim Bearbeiten', () => {
  const neu = markupOf(budgetUi.loanFormFields(null, { startMonth: '2026-03' }));
  const ids = [...neu.matchAll(/<(?:input|select|textarea)[^>]*\sid="(lm-[a-z-]+)"/g)].map((m) => m[1]);
  // Dazwischen steht nur der Faelligkeitstag (#1631), der zum Monat gehoert.
  assert.deepEqual(ids.slice(ids.indexOf('lm-start') + 1, ids.indexOf('lm-paid') + 1), ['lm-due-day', 'lm-paid'],
    'unter dem ersten Faelligkeitsmonat und seinem Tag');
  assert.match(neu, /<input\b(?=[^>]*\bid="lm-start")(?=[^>]*\bvalue="2026-03")/, 'der Aufrufer bestimmt die Vorbelegung des Startmonats');

  const bestehend = markupOf(budgetUi.loanFormFields(
    { id: 1, title: 'Auto', borrower: 'Bank', total_amount: 1200, installment_count: 12, start_month: '2025-01' },
    { startMonth: '2026-03' },
  ));
  assert.doesNotMatch(bestehend, /id="lm-paid"/, 'ein bestehendes Darlehen traegt keine Raten nach');
  assert.match(bestehend, /<input\b(?=[^>]*\bid="lm-start")(?=[^>]*\bvalue="2025-01")/, 'und behaelt seinen eigenen Startmonat');
});

test('#1648: die Verdrahtung schlaegt die gezahlten Raten wirklich vor', () => {
  const feld = (value = '') => {
    const el = { value, hidden: false, textContent: '', on: {}, style: {}, dataset: {},
      setAttribute() {}, removeAttribute() {}, replaceChildren() {},
      classList: { add() {}, remove() {}, toggle() {} } };
    el.addEventListener = (type, fn) => { (el.on[type] ??= []).push(fn); };
    el.fire = (type) => (el.on[type] ?? []).forEach((fn) => fn({ target: el }));
    return el;
  };
  const [jahr, monat] = todayKey().slice(0, 7).split('-').map(Number);
  const vorVierMonaten = (() => {
    const total = jahr * 12 + (monat - 1) - 4;
    return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
  })();
  const felder = {
    '#lm-paid': feld('0'),
    '#lm-start': feld(vorVierMonaten),
    '#lm-installments': feld(''),
  };
  // Alles ausser den drei Feldern fehlt: die uebrigen Verdrahtungen kehren an
  // einem fehlenden Feld um, gemessen wird nur der Vorschlag.
  const panel = { querySelector: (sel) => felder[sel] ?? null, querySelectorAll: () => [] };

  budgetUi.wireLoanFormFields(panel);
  assert.equal(felder['#lm-paid'].value, '4', 'vier Monate zurueck: vier Raten vorgeschlagen, schon beim Oeffnen');

  felder['#lm-installments'].value = '3';
  felder['#lm-installments'].fire('input');
  assert.equal(felder['#lm-paid'].value, '3', 'nie mehr als die Ratenanzahl');

  felder['#lm-paid'].value = '1';
  felder['#lm-paid'].fire('input');
  felder['#lm-installments'].value = '24';
  felder['#lm-installments'].fire('input');
  felder['#lm-start'].fire('change');
  assert.equal(felder['#lm-paid'].value, '1', 'eine selbst gesetzte Zahl bleibt stehen');
});

test('#1648: bei einem Zins-Darlehen deckelt der Vorschlag an der Laufzeit der Server-Vorschau und laeuft nie in ein 400', async () => {
  // POST /loans lehnt mehr gezahlte Raten ab, als das Darlehen hat. Mit Zins
  // leitet der Server die Laufzeit ab; der Dialog kennt sie nur aus der Vorschau
  // (POST /loans/preview, total_months - dieselbe Zahl, die als
  // installment_count gespeichert wird). Der Vorschlag blieb dort ungedeckelt:
  // ein Startmonat 30 Monate zurueck schlug bei 12 Monaten Laufzeit 30 Raten vor
  // (Codex-Review auf #1651). Gemessen wird am Aufrufer wireLoanFormFields(),
  // mit der echten Vorschau-Verdrahtung und einer gestellten Server-Antwort.
  const feld = (value = '') => {
    const el = { value, hidden: false, textContent: '', placeholder: '', on: {}, style: {}, dataset: {},
      setAttribute() {}, removeAttribute() {}, replaceChildren() {},
      classList: { add() {}, remove() {}, toggle() {} } };
    el.addEventListener = (type, fn) => { (el.on[type] ??= []).push(fn); };
    el.fire = (type) => (el.on[type] ?? []).forEach((fn) => fn({ target: el }));
    return el;
  };
  const [jahr, monat] = todayKey().slice(0, 7).split('-').map(Number);
  const total = jahr * 12 + (monat - 1) - 30;
  const vorDreissigMonaten = `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
  const felder = {
    '#lm-paid': feld('0'),
    '#lm-start': feld(vorDreissigMonaten),
    '#lm-installments': feld(''),
    '#lm-interest-mode': feld('fixed'),
    '#lm-interest-fields': feld(),
    '#lm-variable-fields': feld(),
    '#lm-manual-fields': feld(),
    '#lm-interest-preview': feld(),
    '#lm-principal': feld('10000'),
    '#lm-fixed-rate': feld('3'),
    '#lm-initial-repayment': feld('90'),
    '#lm-fixed-period': feld(''),
    '#lm-followup-rate': feld(''),
  };
  const panel = { querySelector: (sel) => felder[sel] ?? null, querySelectorAll: () => [] };
  const paid = felder['#lm-paid'];
  const nachDerVorschau = () => new Promise((resolve) => setTimeout(resolve, 400));

  const vorher = globalThis.__apiStub;
  const anfragen = [];
  let antwort = () => ({ data: { ok: true, total_months: 12, monthly_payment: 850, total_interest: 200 } });
  globalThis.__apiStub = {
    post: (path, body) => { anfragen.push({ path, body }); return antwort(); },
  };
  try {
    budgetUi.wireLoanFormFields(panel);
    assert.equal(paid.value, '0', 'solange die Laufzeit unbekannt ist, wird keine ungepruefte Zahl vorgeschlagen');

    await nachDerVorschau();
    assert.equal(anfragen.at(-1)?.path, '/budget/loans/preview', 'Vorbedingung: die Vorschau wurde wirklich gefragt');
    assert.equal(paid.value, '12', '30 Monate zurueck, 12 Monate Laufzeit: hoechstens 12 Raten');

    // Neue Angaben machen die bekannte Laufzeit sofort ungueltig.
    antwort = () => ({ data: { ok: true, total_months: 240, monthly_payment: 50, total_interest: 2000 } });
    felder['#lm-initial-repayment'].value = '2';
    felder['#lm-initial-repayment'].fire('input');
    assert.equal(paid.value, '0', 'zwischen Eingabe und Antwort steht keine veraltete Deckelung');
    await nachDerVorschau();
    assert.equal(paid.value, '30', 'eine Laufzeit ueber dem Abstand laesst den Abstand stehen');

    // Angaben, aus denen der Server keine Laufzeit ableitet.
    antwort = () => ({ data: { ok: false } });
    felder['#lm-fixed-rate'].fire('input');
    await nachDerVorschau();
    assert.equal(paid.value, '0', 'ohne ableitbare Laufzeit kein Vorschlag');

    // Eine ueberholte Antwort setzt keine Laufzeit: die erste Anfrage haengt,
    // die zweite antwortet, dann erst kommt die erste zurueck.
    let ersteAufloesen;
    antwort = () => new Promise((resolve) => { ersteAufloesen = resolve; });
    felder['#lm-fixed-rate'].fire('input');
    await nachDerVorschau();
    antwort = () => ({ data: { ok: true, total_months: 240, monthly_payment: 50, total_interest: 2000 } });
    felder['#lm-fixed-rate'].fire('input');
    await nachDerVorschau();
    assert.equal(paid.value, '30');
    ersteAufloesen({ data: { ok: true, total_months: 6, monthly_payment: 1700, total_interest: 50 } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(paid.value, '30', 'die spaete Antwort der vorigen Angaben deckelt nicht nach');

    // Zurueck auf "ohne Zins": die abgeleitete Laufzeit gilt dort nicht mehr.
    felder['#lm-interest-mode'].value = 'none';
    felder['#lm-interest-mode'].fire('change');
    assert.equal(paid.value, '30', 'ohne Zins und ohne Ratenanzahl bleibt der Abstand');
  } finally { globalThis.__apiStub = vorher; }
});

// ─── #1656: Absage des Darlehens-Dialogs -> Feld und Satz ───────────────────
// saveLoanFromPanel() zeigte `err.data.error` als Toast: den englischen Satz des
// Servers, in jeder Sprache und an keinem Feld. Der Server nennt jetzt zu jeder
// 400 des Formulars einen `reason`, LOAN_REFUSALS ordnet ihm Feld und Satz zu.
// Den Klick selbst misst test-budget-loan-dialogs-browser.js.

test('#1656: eine Absage des Darlehens-Dialogs wird nie zum Satz des Servers', () => {
  const raw = 'A sentence this client has never seen.';
  const online = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true, writable: true });
  try {
    // Der Test-Loader liefert fuer t(key) den Schluessel selbst.
    assert.deepEqual(
      budgetUi.loanSaveError({ status: 400, message: raw, data: { error: raw, code: 400, reason: 'loan_paid_installments_exceed' } }),
      { fields: '#lm-paid', message: 'budget.loanPaidInstallmentsTooMany' },
    );
    assert.deepEqual(
      budgetUi.loanSaveError({ status: 400, message: raw, data: { error: raw, code: 400, reason: 'loan_paid_installments_invalid' } }),
      { fields: '#lm-paid', message: 'budget.loanPaidInstallmentsInvalid' },
    );
    // Bearbeiten: ohne Zins steht die Ratenanzahl da, mit Zins die Tilgung.
    assert.deepEqual(
      budgetUi.loanSaveError({ status: 400, data: { error: raw, reason: 'loan_term_below_paid' } }),
      { fields: '#lm-installments, #lm-initial-repayment', message: 'budget.loanTermBelowPaid' },
    );
    // Kein, ein unbekannter oder ein boesartiger Grund: der allgemeine Satz des Dialogs.
    for (const reason of [undefined, null, '', 'some_future_reason', '__proto__', 'constructor', 'toString', 7]) {
      assert.deepEqual(
        budgetUi.loanSaveError({ status: 400, message: raw, data: { error: raw, code: 400, reason } }),
        { fields: null, message: 'budget.loanSaveFailed' }, String(reason),
      );
    }
    // Andere Antworten: der Satz der App, wo sie einen hat - sonst der des Dialogs.
    for (const [err, key] of [
      [{ status: 403, message: raw, data: { error: raw } }, 'common.errorNoPermission'],
      [{ status: 404, message: raw, data: { error: raw } }, 'common.errorNotFound'],
      [{ status: 500, message: raw, data: { error: raw } }, 'common.errorServer'],
      [{ status: 0, message: raw }, 'common.errorOfflineMutation'],
      [{ status: 409, message: raw, data: { error: raw } }, 'budget.loanSaveFailed'],
      [{ status: 429, message: raw, data: { error: raw } }, 'budget.loanSaveFailed'],
      [{ message: raw }, 'budget.loanSaveFailed'],
      [undefined, 'budget.loanSaveFailed'],
    ]) {
      assert.deepEqual(budgetUi.loanSaveError(err), { fields: null, message: key }, JSON.stringify(err));
    }
    // Ein Grund zaehlt nur an einer 400.
    assert.deepEqual(
      budgetUi.loanSaveError({ status: 500, data: { error: raw, reason: 'loan_paid_installments_exceed' } }),
      { fields: null, message: 'common.errorServer' },
    );
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: online, configurable: true, writable: true });
  }
});

test('#1656: jeder Grund des Servers ist eingeordnet, jedes Feld gibt es, jeder Satz steht in jeder Sprache', () => {
  const server = read('../server/routes/budget/loans.js');
  // Bis zu den Raten: was danach kommt (Rate abhaken), ist kein Formular und
  // steht seit #1668 in BUDGET_REFUSALS.
  const formPart = server.slice(0, server.indexOf("router.post('/loans/:id/payments'"));
  assert.ok(formPart.length > 1000, 'Vorbedingung: der Teil vor den Raten wurde gefunden');
  const atServer = new Set([...formPart.matchAll(/\brefusals?\('(loan_[a-z_]+)'/g)].map((m) => m[1]));
  assert.ok(atServer.size >= 20, `zu wenige Gruende gelesen (${atServer.size}) - das Muster greift nicht mehr`);
  const known = new Set(budgetUi.LOAN_REFUSALS.keys());
  assert.deepEqual([...atServer].filter((r) => !known.has(r)), [], 'ein Grund des Servers ohne Feld und Satz im Dialog');
  assert.deepEqual([...known].filter((r) => !atServer.has(r)), [], 'der Dialog fuehrt einen Grund, den der Server nicht mehr schickt');
  // Kein Formular-400 ohne Grund: jede Absage von POST/PUT /loans laeuft ueber refuse().
  const form = server.slice(server.indexOf("router.post('/loans', "), server.indexOf("router.post('/loans/:id/payments'"));
  assert.ok(form.length > 1000, 'Vorbedingung: der Abschnitt der beiden Formular-Routen wurde gefunden');
  assert.doesNotMatch(form, /status\(400\)/, 'eine 400 des Formulars geht am Grund vorbei');

  // Jedes genannte Feld steht im Formular - sonst landete die Absage still im Toast.
  const html = markupOf(budgetUi.loanFormFields(null, { startMonth: '2026-01' }))
    + markupOf(budgetUi.loanFormFields({ id: 1, title: 'T', borrower: 'B', total_amount: 100, installment_count: 2, start_month: '2026-01' }, { startMonth: '2026-01' }));
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length >= 26, `zu wenige Sprachdateien gelesen (${files.length})`);
  const locales = files.map((name) => [name, JSON.parse(readFileSync(new URL(name, dir), 'utf8'))]);
  const NEW = new Set(['budget.loanPaidInstallmentsInvalid', 'budget.loanPaidInstallmentsTooMany', 'budget.loanTermBelowPaid', 'budget.loanSaveFailed']);
  const keys = new Set();
  for (const [reason, [fields, key, keyWithMax]] of budgetUi.LOAN_REFUSALS) {
    keys.add(key);
    if (keyWithMax) keys.add(keyWithMax);
    for (const selector of (fields ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
      assert.match(selector, /^#lm-[a-z-]+$/, `${reason}: ${selector}`);
      // #lm-account gibt es nur, wenn ein Konto angelegt ist.
      if (selector === '#lm-account') continue;
      assert.ok(html.includes(`id="${selector.slice(1)}"`), `${reason}: das Feld ${selector} steht nicht im Formular`);
    }
  }
  for (const key of new Set([...keys, ...NEW])) {
    const seen = new Map();
    for (const [name, data] of locales) {
      const text = key.split('.').reduce((node, part) => node?.[part], data);
      assert.ok(typeof text === 'string' && text.trim().length > 0, `${name}: ${key} fehlt`);
      if (NEW.has(key)) {
        assert.doesNotMatch(text, /[\u2013\u2014]/, `${name}: ${key} traegt einen Gedankenstrich`);
        seen.set(name, text);
      }
    }
    // Kein deutscher oder englischer Satz in einer dritten Sprache.
    for (const [name, text] of seen) {
      if (name === 'de.json' || name === 'en.json') continue;
      assert.notEqual(text, seen.get('de.json'), `${name}: ${key} ist der deutsche Satz`);
      assert.notEqual(text, seen.get('en.json'), `${name}: ${key} ist der englische Satz`);
    }
  }
});

test('#1656: die Textfelder des Darlehens lassen nicht mehr zu, als der Server annimmt', () => {
  const html = markupOf(budgetUi.loanFormFields(null, { startMonth: '2026-01' }));
  for (const [id, max] of [['lm-borrower', 100], ['lm-title', 200], ['lm-notes', 1000]]) {
    const tag = html.match(new RegExp(`<(?:input|textarea)[^>]*id="${id}"[^>]*>`))?.[0] ?? '';
    assert.match(tag, new RegExp(`maxlength="${max}"`), `${id}: ${tag}`);
  }
});

// ─── #1668: die uebrigen Saetze des Servers, und genauere im Darlehens-Dialog ─
// Nach #1656 zeigte nur der Darlehens-Dialog seine Absagen uebersetzt und am
// Feld. 13 weitere Stellen dieser Seite schrieben `err.data.error` in einen
// Toast - englisch oder, fuer das Konto, deutsch. Und vier Saetze des Dialogs
// waren ungenau: "tilgt nicht" fuer ein Darlehen, das zu lange laeuft, "Anzahl
// eingeben" fuer 361 Raten, "zu viele" ohne Zahl, und der allgemeine Satz an
// Titel, Notizen, Waehrung und Konto.

const SERVER_SENTENCE = 'A sentence this client has never seen.';

function withOnline(fn) {
  const before = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true, writable: true });
  try { return fn(); } finally {
    Object.defineProperty(globalThis, 'navigator', { value: before, configurable: true, writable: true });
  }
}

test('#1668: der Darlehens-Dialog nennt die Grenze und hat fuer jedes Feld einen eigenen Satz', () => withOnline(() => {
  const refusal = (reason, extra = {}) => ({ status: 400, message: SERVER_SENTENCE, data: { error: SERVER_SENTENCE, code: 400, reason, ...extra } });
  for (const [reason, extra, fields, message] of [
    // Laeuft zu lange: ein eigener Satz mit der Grenze, nicht mehr "tilgt nicht".
    ['loan_term_too_long', { max: 600 }, '#lm-initial-repayment', 'budget.loanTermTooLong{"max":600}'],
    ['loan_not_amortizing', {}, '#lm-initial-repayment', 'budget.loanPreviewInvalid'],
    // 361 Raten: der Satz nennt 360.
    ['loan_installments_invalid', { max: 360 }, '#lm-installments', 'budget.loanInstallmentsRange{"max":360}'],
    // Zu viele gezahlte Raten: mit dem Maximum, wo der Server es kennt.
    ['loan_paid_installments_exceed', { max: 12 }, '#lm-paid', 'budget.loanPaidInstallmentsMax{"max":12}'],
    ['loan_paid_installments_exceed', { max: 0 }, '#lm-paid', 'budget.loanPaidInstallmentsMax{"max":0}'],
    // Ohne (lesbare) Grenze bleibt der Satz ohne Zahl - nie "undefined" oder "NaN".
    ['loan_paid_installments_exceed', {}, '#lm-paid', 'budget.loanPaidInstallmentsTooMany'],
    ['loan_paid_installments_exceed', { max: '12' }, '#lm-paid', 'budget.loanPaidInstallmentsTooMany'],
    ['loan_paid_installments_exceed', { max: -1 }, '#lm-paid', 'budget.loanPaidInstallmentsTooMany'],
    ['loan_paid_installments_exceed', { max: 1.5 }, '#lm-paid', 'budget.loanPaidInstallmentsTooMany'],
    ['loan_installments_invalid', { max: null }, '#lm-installments', 'budget.loanInstallmentsRequired'],
    ['loan_term_too_long', {}, '#lm-initial-repayment', 'budget.loanPreviewInvalid'],
    // Ein Satz ohne Grenze nimmt keine an, auch wenn eine mitkommt.
    ['loan_not_amortizing', { max: 600 }, '#lm-initial-repayment', 'budget.loanPreviewInvalid'],
    // Eigene Saetze statt des allgemeinen.
    ['loan_title_invalid', {}, '#lm-title', 'budget.loanTitleInvalid'],
    ['loan_notes_invalid', {}, '#lm-notes', 'budget.loanNotesInvalid'],
    ['loan_currency_invalid', {}, '#lm-currency', 'budget.loanCurrencyInvalid'],
    ['loan_account_invalid', {}, '#lm-account', 'budget.accountNotFound'],
  ]) {
    assert.deepEqual(budgetUi.loanSaveError(refusal(reason, extra)), { fields, message }, `${reason} ${JSON.stringify(extra)}`);
  }
  // Kein Feld des Formulars traegt mehr den allgemeinen Satz.
  for (const [reason, [fields, key]] of budgetUi.LOAN_REFUSALS) {
    if (fields) assert.notEqual(key, 'budget.loanSaveFailed', `${reason}: der allgemeine Satz steht an ${fields}`);
  }
}));

test('#1668: eine Absage der Budget-Seite wird nie zum Satz des Servers', () => withOnline(() => {
  const at = (status, reason, extra = {}) => ({ status, message: SERVER_SENTENCE, data: { error: SERVER_SENTENCE, code: status, reason, ...extra } });
  // Jeder gefuehrte Grund: sein Feld, sein Satz - an einer 400 und an einer 409.
  assert.ok(budgetUi.BUDGET_REFUSALS.size >= 30, `Vorbedingung: die Liste ist gefuellt (${budgetUi.BUDGET_REFUSALS.size})`);
  for (const [reason, [fields, key]] of budgetUi.BUDGET_REFUSALS) {
    for (const status of [400, 409]) {
      const got = budgetUi.budgetError(at(status, reason));
      assert.deepEqual(got, { fields, message: key }, `${reason} an ${status}`);
      assert.notEqual(got.message, SERVER_SENTENCE);
    }
  }
  // Einzeln gepinnt, was der Auftrag nennt: Feld und Satz je Grund.
  for (const [reason, fields, key] of [
    ['entry_account_invalid', '#bm-account', 'budget.accountNotFound'],
    ['entry_amount_invalid', '#bm-amount, #cb-amount, #bt-amount', 'budget.validAmountRequired'],
    ['entry_amount_exceeds_loan', '#bm-amount', 'budget.amountExceedsLoanRemaining'],
    ['entry_date_invalid', '#bm-date, #cb-date', 'calendar.invalidDate'],
    ['entry_subcategory_invalid', '#bm-subcategory', 'budget.subcategoryRequired'],
    ['series_start_too_early', '#bm-date', 'budget.seriesStartTooEarly'],
    ['entry_responsible_invalid', null, 'budget.responsibleNotMember'],
    ['account_name_invalid', '#am-name', 'common.titleRequired'],
    ['account_credit_limit_invalid', '#am-credit-limit', 'budget.validAmountRequired'],
    ['category_exists', null, 'category.errorExists'],
    ['subcategory_exists', null, 'category.errorSubExists'],
    ['loan_settled', null, 'budget.loanAlreadyPaid'],
    ['loan_installment_paid', null, 'budget.loanInstallmentAlreadyPaid'],
    ['loan_payment_amount_exceeds', null, 'budget.amountExceedsLoanRemaining'],
  ]) {
    assert.deepEqual(budgetUi.budgetError(at(400, reason)), { fields, message: key }, reason);
  }
  // Kein, ein unbekannter oder ein boesartiger Grund: der allgemeine Satz der
  // Stelle - beim Speichern der eine, sonst der andere.
  for (const reason of [undefined, null, '', 'some_future_reason', '__proto__', 'constructor', 'toString', 7]) {
    for (const status of [400, 409]) {
      assert.deepEqual(budgetUi.budgetError(at(status, reason)), { fields: null, message: 'common.errorOccurred' }, String(reason));
      assert.deepEqual(
        budgetUi.budgetError(at(status, reason), 'budget.saveFailed'), { fields: null, message: 'budget.saveFailed' }, String(reason),
      );
    }
  }
  // Ein Grund des Darlehens-Formulars gehoert dem Dialog, nicht dieser Liste.
  assert.deepEqual(budgetUi.budgetError(at(400, 'loan_title_invalid')), { fields: null, message: 'common.errorOccurred' });
  // Andere Antworten: der Satz der App, wo sie einen hat - sonst der allgemeine.
  for (const [err, key] of [
    [{ status: 403, message: SERVER_SENTENCE, data: { error: SERVER_SENTENCE } }, 'common.errorNoPermission'],
    [{ status: 403, data: { error: SERVER_SENTENCE, reason: 'module_read_only' } }, 'settings.permReadOnlyBanner'],
    [{ status: 404, message: SERVER_SENTENCE, data: { error: SERVER_SENTENCE } }, 'common.errorNotFound'],
    [{ status: 500, message: SERVER_SENTENCE, data: { error: SERVER_SENTENCE } }, 'common.errorServer'],
    [{ status: 0, message: SERVER_SENTENCE }, 'common.errorOfflineMutation'],
    [{ status: 429, message: SERVER_SENTENCE, data: { error: SERVER_SENTENCE } }, 'common.errorOccurred'],
    [{ message: SERVER_SENTENCE }, 'common.errorOccurred'],
    [new TypeError(SERVER_SENTENCE), 'common.errorOccurred'],
    [undefined, 'common.errorOccurred'],
  ]) {
    assert.deepEqual(budgetUi.budgetError(err), { fields: null, message: key }, JSON.stringify(err));
  }
  // Ein Grund zaehlt nur an einer Absage, nicht an einem Serverfehler.
  assert.deepEqual(budgetUi.budgetError(at(500, 'entry_account_invalid')), { fields: null, message: 'common.errorServer' });
}));

test('#1668: die Absage steht am Feld des offenen Dialogs, sonst im Toast', () => withOnline(() => {
  const toasts = [];
  const marks = [];
  const yuvomi = global.window.yuvomi;
  global.window.yuvomi = { ...yuvomi, showToast: (...args) => toasts.push(args) };
  globalThis.__reportFieldError = (input, message) => marks.push([input.id, message]);
  const field = (id, { hidden = false, isConnected = true } = {}) => ({ id, isConnected, closest: (sel) => (sel === '[hidden]' && hidden ? {} : null) });
  const panelWith = (fields) => ({
    querySelectorAll: (selector) => selector.split(',').map((s) => s.trim().slice(1)).map((id) => fields[id]).filter(Boolean),
  });
  const refusal = (reason, status = 400) => ({ status, message: SERVER_SENTENCE, data: { error: SERVER_SENTENCE, code: status, reason } });
  const shown = (fn) => { toasts.length = 0; marks.length = 0; fn(); return { toasts: [...toasts], marks: [...marks] }; };
  try {
    // Buchungsdialog: das Konto gibt es nicht mehr -> am Konto-Feld, kein Toast.
    const entryPanel = panelWith({ 'bm-account': field('bm-account'), 'bm-amount': field('bm-amount'), 'bm-date': field('bm-date') });
    assert.deepEqual(
      shown(() => budgetUi.showBudgetError(refusal('entry_account_invalid'), { panel: entryPanel, fallback: 'budget.saveFailed' })),
      { toasts: [], marks: [['bm-account', 'budget.accountNotFound']] },
    );
    // Derselbe Grund in zwei Dialogen: gezeigt wird am Feld, das der offene hat.
    assert.deepEqual(
      shown(() => budgetUi.showBudgetError(refusal('entry_amount_invalid'), { panel: entryPanel })),
      { toasts: [], marks: [['bm-amount', 'budget.validAmountRequired']] },
    );
    const confirmPanel = panelWith({ 'cb-amount': field('cb-amount'), 'cb-date': field('cb-date') });
    assert.deepEqual(
      shown(() => budgetUi.showBudgetError(refusal('entry_amount_invalid'), { panel: confirmPanel })),
      { toasts: [], marks: [['cb-amount', 'budget.validAmountRequired']] },
    );
    // Kontodialog.
    const accountPanel = panelWith({ 'am-name': field('am-name'), 'am-credit-limit': field('am-credit-limit', { hidden: true }) });
    assert.deepEqual(
      shown(() => budgetUi.showBudgetError(refusal('account_name_invalid'), { panel: accountPanel })),
      { toasts: [], marks: [['am-name', 'common.titleRequired']] },
    );
    // Ein verstecktes Feld (Kreditlimit bei einem Girokonto) kann nichts zeigen: Toast.
    assert.deepEqual(
      shown(() => budgetUi.showBudgetError(refusal('account_credit_limit_invalid'), { panel: accountPanel })),
      { toasts: [['budget.validAmountRequired', 'danger']], marks: [] },
    );
    // Ebenso ein Feld, dessen Dialog inzwischen zu ist.
    const closed = panelWith({ 'bm-account': field('bm-account', { isConnected: false }) });
    assert.deepEqual(
      shown(() => budgetUi.showBudgetError(refusal('entry_account_invalid'), { panel: closed })),
      { toasts: [['budget.accountNotFound', 'danger']], marks: [] },
    );
    // Ohne Dialog (Rate abhaken, Loeschen): immer der Toast, mit dem Satz der App.
    assert.deepEqual(
      shown(() => budgetUi.showBudgetError(refusal('loan_installment_paid', 409))),
      { toasts: [['budget.loanInstallmentAlreadyPaid', 'danger']], marks: [] },
    );
    assert.deepEqual(
      shown(() => budgetUi.showBudgetError(refusal('entry_account_invalid'))),
      { toasts: [['budget.accountNotFound', 'danger']], marks: [] },
    );
    // Ein Grund ohne Feld bleibt auch im Dialog ein Toast.
    assert.deepEqual(
      shown(() => budgetUi.showBudgetError(refusal('entry_responsible_invalid'), { panel: entryPanel })),
      { toasts: [['budget.responsibleNotMember', 'danger']], marks: [] },
    );
    // Nichts davon ist der Satz des Servers.
    for (const reason of [...budgetUi.BUDGET_REFUSALS.keys(), 'unknown_reason', undefined]) {
      const out = shown(() => budgetUi.showBudgetError(refusal(reason), { panel: entryPanel }));
      const texts = [...out.toasts.map((t) => t[0]), ...out.marks.map((m) => m[1])];
      assert.equal(texts.length, 1, String(reason));
      assert.notEqual(texts[0], SERVER_SENTENCE, String(reason));
    }
  } finally {
    global.window.yuvomi = yuvomi;
    delete globalThis.__reportFieldError;
  }
}));

/** Jeder Grund, den eine Datei des Servers einer Absage mitgibt. */
function serverReasons(file) {
  const src = read(`../server/routes/budget/${file}`);
  return new Set([
    // refusal('x', ...), refusals('x', ...) - auch ueber einen Zeilenumbruch.
    ...[...src.matchAll(/\brefusals?\(\s*'([a-z]+(?:_[a-z]+)+)'/g)].map((m) => m[1]),
    // ['x', str(...)] - die Pruefungen, die eine Route nur bei gesetztem Feld faehrt.
    ...[...src.matchAll(/\['([a-z]+(?:_[a-z]+)+)', (?:str|num|oneOf|rrule|validateDate|validateColor|intervalCountCheck)\(/g)].map((m) => m[1]),
    // reason: 'x' an einer ausgeschriebenen Antwort.
    ...[...src.matchAll(/\breason: '([a-z]+(?:_[a-z]+)+)'/g)].map((m) => m[1]),
  ]);
}

test('#1668: jeder Grund der Budget-Routen ist eingeordnet, jedes Feld gibt es, jeder Satz steht in jeder Sprache', async () => {
  const atServer = new Set(['entries.js', 'entry-create.js', 'accounts.js', 'categories.js', 'loans.js', 'transfers.js'].flatMap((file) => [...serverReasons(file)]));
  assert.ok(atServer.size >= 55, `zu wenige Gruende gelesen (${atServer.size}) - das Muster greift nicht mehr`);
  for (const probe of ['entry_account_invalid', 'series_end_refused', 'series_start_too_early', 'entry_start_date_invalid', 'account_credit_limit_invalid', 'loan_settled', 'category_exists']) {
    assert.ok(atServer.has(probe), `Vorbedingung: der Leser sieht ${probe}`);
  }
  // Wer welchen Grund liest: der Darlehens-Dialog seine, die Verwaltung der
  // Kategorien ihre (category-manager.ts), alles andere diese Seite.
  const loanForm = new Set(budgetUi.LOAN_REFUSALS.keys());
  const READ_BY_CATEGORY_MANAGER = ['category_in_use', 'category_last', 'subcategory_in_use', 'subcategory_last'];
  const manager = read('../public/components/category-manager/index.ts');
  for (const reason of READ_BY_CATEGORY_MANAGER) {
    assert.ok(atServer.has(reason), `${reason} schickt der Server nicht mehr`);
    assert.ok(manager.includes(`'${reason}'`), `${reason} liest die Kategorien-Verwaltung nicht mehr`);
  }
  // "Gibt es nicht mehr" sagt die Verwaltung ueber CASE_MESSAGES (#1909).
  const READ_VIA_CASE_MESSAGES = ['budget_category_not_found', 'budget_subcategory_not_found'];
  const caseMessages = read('../public/utils/friendly-error.ts');
  for (const reason of READ_VIA_CASE_MESSAGES) {
    assert.ok(atServer.has(reason), `${reason} schickt der Server nicht mehr`);
    assert.ok(caseMessages.includes(`['${reason}',`), `${reason} hat keinen Satz in CASE_MESSAGES`);
  }
  const elsewhere = new Set([...loanForm, ...READ_BY_CATEGORY_MANAGER, ...READ_VIA_CASE_MESSAGES]);
  const known = new Set(budgetUi.BUDGET_REFUSALS.keys());
  assert.deepEqual(
    [...atServer].filter((r) => !known.has(r) && !elsewhere.has(r)), [],
    'ein Grund des Servers ohne Feld und Satz auf der Seite',
  );
  assert.deepEqual([...known].filter((r) => !atServer.has(r)), [], 'die Seite fuehrt einen Grund, den der Server nicht mehr schickt');
  assert.deepEqual([...known].filter((r) => loanForm.has(r)), [], 'ein Grund steht in beiden Listen');

  // Keine Absage der Schreibrouten geht am Grund vorbei. Uebrig bleiben die
  // Lesewege (month, q, range, anchor) - die fragt kein Dialog.
  for (const [file, allowed] of [['entries.js', 3], ['accounts.js', 0], ['categories.js', 0], ['loans.js', 0]]) {
    const src = read(`../server/routes/budget/${file}`);
    const bare = [...src.matchAll(/status\((400|409)\)\.json\(\{(?:(?!\}\);)[\s\S])*?\}\)/g)].filter((m) => !/reason:/.test(m[0]));
    assert.equal(bare.length, allowed, `${file}: ${bare.map((m) => m[0].slice(0, 70)).join(' | ')}`);
  }

  // Jedes genannte Feld steht in einem gezeichneten Dialog: test:budget-dialogs (Budget PR 3c).

  // Jeder Satz steht in jeder Sprache; die neuen ohne Gedankenstrich, nicht
  // deutsch und nicht englisch in einer dritten Sprache, mit ihrem Platzhalter.
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length >= 26, `zu wenige Sprachdateien gelesen (${files.length})`);
  const locales = files.map((name) => [name, JSON.parse(readFileSync(new URL(name, dir), 'utf8'))]);
  const NEW = new Map([
    ['budget.loanTermTooLong', true], ['budget.loanInstallmentsRange', true], ['budget.loanPaidInstallmentsMax', true],
    ['budget.loanTitleInvalid', false], ['budget.loanNotesInvalid', false], ['budget.loanCurrencyInvalid', false],
    ['budget.accountNotFound', false], ['budget.saveFailed', false], ['budget.loanAlreadyPaid', false],
    ['budget.loanInstallmentAlreadyPaid', false], ['budget.amountExceedsLoanRemaining', false],
    ['budget.responsibleNotMember', false], ['budget.seriesStartTooEarly', false],
  ]);
  const keys = new Set(['common.errorOccurred', ...NEW.keys()]);
  for (const list of [budgetUi.BUDGET_REFUSALS, budgetUi.LOAN_REFUSALS]) {
    for (const [, [, key, keyWithMax]] of list) { keys.add(key); if (keyWithMax) keys.add(keyWithMax); }
  }
  for (const key of keys) {
    const seen = new Map();
    for (const [name, data] of locales) {
      const text = key.split('.').reduce((node, part) => node?.[part], data);
      assert.ok(typeof text === 'string' && text.trim().length > 0, `${name}: ${key} fehlt`);
      if (!NEW.has(key)) continue;
      assert.doesNotMatch(text, /[\u2013\u2014]/, `${name}: ${key} traegt einen Gedankenstrich`);
      // Die Grenze ist ein Platzhalter, keine feste Zahl im Text.
      assert.equal(text.includes('{{max}}'), NEW.get(key), `${name}: ${key} und {{max}}`);
      assert.doesNotMatch(text, /360|600/, `${name}: ${key} nennt die Grenze fest`);
      seen.set(name, text);
    }
    for (const [name, text] of seen) {
      if (name === 'de.json' || name === 'en.json') continue;
      assert.notEqual(text, seen.get('de.json'), `${name}: ${key} ist der deutsche Satz`);
      assert.notEqual(text, seen.get('en.json'), `${name}: ${key} ist der englische Satz`);
    }
  }
});

/* GEMESSEN WIRD DIE EINE ZEILE, NICHT DER GEZEIGTE ZUSTAND (#2443, Hysterese).
 * Die Attrappe setzt den Titel so, wie ihn das Stylesheet setzt: in der eigenen
 * Zeile hat er die ganze Breite und passt immer, neben dem Stepper nur den
 * Rest. Wer den gezeigten Zustand misst, schaltet die Klasse beim naechsten
 * Rueckruf wieder ab - der Kopf flackert zwischen zwei Hoehen. */
test('#2443: syncHeadFit misst den Titel neben dem Stepper, egal wie der Kopf gerade steht', () => {
  const OWN = 'budget-nav--period-own-row';
  const makeNav = ({ text, oneRowWidth, ownRowWidth, collapsed = false, own = false }) => {
    const classes = new Set(['budget-nav', ...(collapsed ? ['is-collapsed'] : []), ...(own ? [OWN] : [])]);
    const classList = {
      contains: (c) => classes.has(c),
      remove: (c) => classes.delete(c),
      add: (c) => classes.add(c),
      toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); return on; },
    };
    const title = {
      get clientWidth() { return classes.has(OWN) ? ownRowWidth : oneRowWidth; },
      get scrollWidth() { return Math.max(text, this.clientWidth); },
    };
    return { isConnected: true, classList, querySelector: (sel) => (sel.includes('page-toolbar__title') ? title : null), has: (c) => classes.has(c) };
  };
  const { syncHeadFit } = budgetUi;

  // es "Presupuesto" bei 390px: 195px Text, 126px neben dem Stepper, 322px allein.
  const es = makeNav({ text: 195, oneRowWidth: 126, ownRowWidth: 322 });
  syncHeadFit(es);
  assert.equal(es.has(OWN), true, 'gekuerzt neben dem Stepper: der Stepper bekommt die eigene Zeile');
  // Jeder weitere Rueckruf (der Kopf wurde durch die Klasse hoeher) einzeln
  // geprueft: ein Pendeln faellt sonst bei ungerader Zahl nicht auf.
  for (let call = 2; call <= 4; call += 1) {
    syncHeadFit(es);
    assert.equal(es.has(OWN), true, `Rueckruf ${call}: in der eigenen Zeile passt der Titel - die Klasse darf deshalb nicht wieder gehen`);
  }

  // de "Budget" bei 390px: 106px Text in 126px, bleibt einzeilig - auch aus der eigenen Zeile heraus.
  const de = makeNav({ text: 106, oneRowWidth: 126, ownRowWidth: 322, own: true });
  syncHeadFit(de);
  assert.equal(de.has(OWN), false, 'passt der Titel neben den Stepper, rueckt der Stepper zurueck');

  // Eingeklappt misst der Kopf nicht (R19): der Titel ist aus dem Bild, der Stand von oben bleibt.
  const folded = makeNav({ text: 106, oneRowWidth: 1, ownRowWidth: 1, collapsed: true, own: true });
  syncHeadFit(folded);
  assert.equal(folded.has(OWN), true, 'eingeklappt aendert die Messung nichts');

  // Ein verborgener Kopf (0px) sagt nichts ueber die Zeile.
  const hidden = makeNav({ text: 0, oneRowWidth: 0, ownRowWidth: 0, own: true });
  syncHeadFit(hidden);
  assert.equal(hidden.has(OWN), true, 'ein Kopf ohne Breite behaelt seinen Stand');
});

test('R16: formatMonthYear kennt die Kurzform des Monats', async () => {
  const i18n = await import('../public/i18n.js');
  const long = i18n.formatMonthYear(2026, 9);
  const short = i18n.formatMonthYear(2026, 9, { month: 'short' });
  assert.ok(long.length > 0 && short.length > 0);
  assert.ok(short.length <= long.length, `${short} ist nicht laenger als ${long}`);
  assert.match(short, /2026/);
});

/* R16 Schritt 2b - EIN ZEITRAUM-KOPF (Critique 2026-10-05, P1 Bausteine): fuenf
 * Module bauten den Stepper je selbst, vier kopierten die Reset-Regel, der
 * Schichtplan hatte sie nicht. Verhalten am Baustein, nicht am Quelltext.
 * Gegen den Stand davor rot gelaufen (Baustein fehlte). */
test('R16: der Zeitraum-Stepper ist ein Baustein - Reihenfolge, Namen, Reset-Regel', async () => {
  const { periodStepperHtml, syncPeriodReset } = await import('../public/utils/period-stepper.ts');
  const html = periodStepperHtml({
    prev: { id: 'p', label: 'Vorheriger Monat' },
    value: { id: 'v', className: 'x__label', text: 'Mai <2026>', live: true },
    next: { id: 'n', label: 'Nächster Monat', keys: 'j' },
    reset: { id: 'r', className: 'x__today', label: 'Aktuell', current: true },
  });
  const at = (needle) => html.indexOf(needle);
  assert.ok(at('id="p"') > 0 && at('id="p"') < at('id="v"') && at('id="v"') < at('id="n"') && at('id="n"') < at('id="r"'),
    'Markup = Tab-Folge: zurueck, Wert, vor, dahinter der Reset');
  assert.match(html, /<button type="button" class="btn btn--icon period-stepper__prev" id="p" aria-label="Vorheriger Monat">/);
  assert.match(html, /class="btn btn--icon period-stepper__next" id="n" aria-label="Nächster Monat" aria-keyshortcuts="j"/);
  assert.match(html, /<span class="period-stepper__value x__label" id="v" aria-live="polite">Mai &lt;2026&gt;<\/span>/, 'der Wert ist Klartext und wird escaped');
  assert.match(html, /class="btn btn--secondary period-stepper__reset x__today is-current" id="r" inert>Aktuell</,
    'im laufenden Zeitraum verborgen per .is-current + inert, nie per hidden');
  assert.doesNotMatch(html, /\shidden[\s>]/);
  assert.throws(() => periodStepperHtml({ prev: {}, next: { label: 'x' } }), /braucht einen Namen/, 'ein Pfeil ohne Objekt-Namen wird nicht ausgeliefert');

  // Reset-Regel: Fokus zuerst zum Zurueck-Pfeil, dann inert; der Wert merkt "daneben".
  const classes = () => { const set = new Set(); return { toggle: (c, on) => (on ? set.add(c) : set.delete(c)), contains: (c) => set.has(c) }; };
  const valueEl = { classList: classes() };
  const btn = { classList: classes(), inert: false, parentElement: { querySelector: () => valueEl } };
  let focused = false;
  const prevBtn = { focus: () => { focused = true; } };
  const root = { querySelector: (sel) => (sel === '#r' ? btn : sel === '#p' ? prevBtn : null) };
  const zuvor = global.document;
  try {
    global.document = { ...zuvor, activeElement: btn };
    syncPeriodReset(root, { reset: '#r', isCurrent: false, prev: '#p' });
    assert.equal(btn.inert, false);
    assert.equal(focused, false);
    assert.equal(valueEl.classList.contains('period-stepper__value--away'), true);
    syncPeriodReset(root, { reset: '#r', isCurrent: true, prev: '#p' });
    assert.equal(focused, true, 'der Fokus wandert VOR dem inert-Werden');
    assert.equal(btn.inert, true);
    assert.equal(btn.classList.contains('is-current'), true);
    assert.equal(valueEl.classList.contains('period-stepper__value--away'), false);
  } finally {
    global.document = zuvor;
  }
});

// --------------------------------------------------------
// Faelligkeitstag am Darlehen (#1631)
// --------------------------------------------------------

const { setDisplayTimeZone } = await import('../public/shared/timezone.ts');

/** Uhr und Haushaltszone der SEITE fuer die Dauer von `fn` stellen. */
async function seiteAm(iso, zone, fn) {
  setDisplayTimeZone(zone);
  mock.timers.enable({ apis: ['Date'], now: new Date(iso) });
  try {
    return await fn();
  } finally {
    mock.timers.reset();
    setDisplayTimeZone(null);
  }
}

const tagesDarlehen = (over = {}) => ({
  id: 7, title: 'Autokredit', borrower: 'Bank', direction: 'borrowed', status: 'active',
  total_amount: 1200, remaining_amount: 1200, paid_amount: 0, paid_installments: 0,
  installment_count: 12, installment_amount: 100, is_settled: false, payments: [],
  next_installment_number: 1, next_due_month: '2026-10', next_due_date: '2026-10-27', due_day: 27, ...over,
});

test('#1631: die Karte nennt das volle Datum, wenn der Server eines liefert, sonst den Monat', () => {
  // formatDate ist im Loader String(d): steht der Schluessel in der Zeile, ist
  // der Datums-Formatierer gerufen worden und nicht der des Monats.
  assert.equal(budgetUi.loanNextDueLabel(tagesDarlehen()), '2026-10-27');
  assert.match(budgetUi.renderLoanCard(tagesDarlehen()),
    /<span>budget\.loanNextDue\{"month":"2026-10-27"\}<\/span>/);
  // Der Server klemmt, die Karte zeigt, was er liefert - sie rechnet nicht selbst.
  assert.match(budgetUi.renderLoanCard(tagesDarlehen({ due_day: 31, next_due_month: '2026-02', next_due_date: '2026-02-28' })),
    /budget\.loanNextDue\{"month":"2026-02-28"\}/);

  // Ohne Faelligkeitstag wie bisher der Monat.
  const ohne = tagesDarlehen({ due_day: null, next_due_date: null });
  assert.equal(budgetUi.loanNextDueLabel(ohne), 'Oktober 2026');
  assert.match(budgetUi.renderLoanCard(ohne), /<span>budget\.loanNextDue\{"month":"Oktober 2026"\}<\/span>/);
  // Ein Darlehen aus einer Antwort, die das Feld noch nicht kennt (Cache), bleibt beim Monat.
  const { next_due_date: _weg, ...alt } = tagesDarlehen();
  assert.equal(budgetUi.loanNextDueLabel(alt), 'Oktober 2026');

  // Getilgt: keine naechste Rate, auch mit Faelligkeitstag.
  const getilgt = tagesDarlehen({ is_settled: true, next_due_month: null, next_due_date: null, next_installment_number: null });
  assert.equal(budgetUi.loanNextDueLabel(getilgt), 'budget.loanPaidStatus');
});

/**
 * "Als bezahlt markieren" als Programm: der echte markLoanPayment() gegen einen
 * API-Stub, der mitschreibt, was gesendet wird, und einen Toast, der mitschreibt,
 * was die Seite sagt.
 */
async function markiere(loan) {
  const posts = [];
  const toasts = [];
  const apiBefore = globalThis.__apiStub;
  const yuvomiBefore = global.window.yuvomi;
  const saved = { ...budgetUi.state };
  const loans = { loans: [loan], summary: {} };
  globalThis.__apiStub = {
    post: async (url, body) => { posts.push([url, body]); return { data: { payment: { id: 55 } } }; },
    get: async (url) => (url === '/budget/loans' ? { data: loans } : { data: url.startsWith('/budget/summary') ? {} : [] }),
  };
  global.window.yuvomi = { ...yuvomiBefore, showToast: (...args) => toasts.push(args) };
  // Ein Container ohne #budget-body: renderBody() kehrt dort um, der Rest laeuft.
  budgetUi.renderBodyForTest({ querySelector: () => null, querySelectorAll: () => [] });
  budgetUi.state.loans = loans;
  try {
    await budgetUi.markLoanPayment(loan.id);
    return { posts, toasts };
  } finally {
    Object.assign(budgetUi.state, saved);
    globalThis.__apiStub = apiBefore;
    global.window.yuvomi = yuvomiBefore;
  }
}

test('#1631: "Als bezahlt markieren" schickt das Datum des Servers und nennt es in der Bestaetigung', async () => {
  // Getippt am 2. November (Haushalt) fuer die Rate vom 27. Oktober.
  await seiteAm('2026-11-01T11:00:00Z', 'Pacific/Kiritimati', async () => {
    assert.equal(todayKey(), '2026-11-02', 'Vorbedingung: der Haushalt steht auf dem 2. November');
    const { posts, toasts } = await markiere(tagesDarlehen());
    assert.deepEqual(posts, [['/budget/loans/7/payments', { installment_number: 1, amount: 100, paid_date: '2026-10-27' }]]);
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0][0], 'budget.loanPaymentAddedOnToast{"date":"2026-10-27"}', 'die Bestaetigung nennt das gebuchte Datum');
    assert.equal(typeof toasts[0][3], 'function', 'und behaelt ihr Rueckgaengig');
  });
  // Frueh getippt: am 25. fuer den 27.
  await seiteAm('2026-10-25T10:00:00Z', 'Europe/Berlin', async () => {
    const { posts } = await markiere(tagesDarlehen());
    assert.equal(posts[0][1].paid_date, '2026-10-27');
  });
});

test('#1631: ohne Faelligkeitstag faellt "Als bezahlt markieren" auf den Tag des Haushalts zurueck', async () => {
  // 01.11. 11:00 UTC: in Pacific/Kiritimati (UTC+14) ist es der 02.11. Wer den
  // UTC-Tag naehme, schickte den 1.
  await seiteAm('2026-11-01T11:00:00Z', 'Pacific/Kiritimati', async () => {
    const ohne = tagesDarlehen({ due_day: null, next_due_date: null });
    assert.equal(budgetUi.loanPaymentDate(ohne), '2026-11-02');
    const { posts, toasts } = await markiere(ohne);
    assert.equal(posts.length, 1);
    assert.equal(posts[0][1].paid_date, '2026-11-02');
    assert.equal(toasts[0][0], 'budget.loanPaymentAddedOnToast{"date":"2026-11-02"}');
    // Auch eine Antwort ohne das Feld (alter Cache) bucht auf heute statt auf nichts.
    const { next_due_date: _weg, ...alt } = tagesDarlehen();
    assert.equal((await markiere(alt)).posts[0][1].paid_date, '2026-11-02');
  });
});

// #1741: ohne Faelligkeitstag nennt der Server fuer eine Rate, deren Monat vorbei
// ist, den Ersten dieses Monats. Das ist das Buchungsdatum, keine Faelligkeit.
const altDarlehen = (over = {}) => tagesDarlehen({
  due_day: null, next_due_month: '2022-01', next_due_date: '2022-01-01', ...over,
});

test('#1741: die Karte nennt fuer eine ueberfaellige Rate ohne Faelligkeitstag weiter den Monat', () => {
  assert.equal(budgetUi.loanNextDueLabel(altDarlehen()), 'Januar 2022');
  const html = budgetUi.renderLoanCard(altDarlehen());
  assert.match(html, /<span>budget\.loanNextDue\{"month":"Januar 2022"\}<\/span>/);
  assert.doesNotMatch(html, /2022-01-01/, 'das Buchungsdatum steht nirgends auf der Karte');
  // Eine Antwort ohne das Feld due_day (alter Cache) behauptet keinen Faelligkeitstag.
  const { due_day: _weg, ...ohneFeld } = altDarlehen();
  assert.equal(budgetUi.loanNextDueLabel(ohneFeld), 'Januar 2022');
  // Mit Faelligkeitstag bleibt das volle Datum, auch fuer eine alte Rate.
  assert.equal(budgetUi.loanNextDueLabel(altDarlehen({ due_day: 5, next_due_date: '2022-01-05' })), '2022-01-05');
});

test('#1741: "Als bezahlt markieren" bucht die ueberfaellige Rate ohne Faelligkeitstag auf das Datum des Servers', async () => {
  await seiteAm('2026-10-06T10:00:00Z', 'Europe/Berlin', async () => {
    assert.equal(todayKey(), '2026-10-06');
    assert.equal(budgetUi.loanPaymentDate(altDarlehen()), '2022-01-01');
    const { posts, toasts } = await markiere(altDarlehen());
    assert.deepEqual(posts, [['/budget/loans/7/payments', { installment_number: 1, amount: 100, paid_date: '2022-01-01' }]]);
    assert.equal(toasts[0][0], 'budget.loanPaymentAddedOnToast{"date":"2022-01-01"}', 'die Bestaetigung nennt das gebuchte Datum');
    // Die Seite entscheidet nicht selbst, ob ein Monat vorbei ist: ohne Datum vom
    // Server (Rate des laufenden Monats) bleibt es bei heute.
    const laufend = altDarlehen({ next_due_month: '2026-10', next_due_date: null });
    assert.equal((await markiere(laufend)).posts[0][1].paid_date, '2026-10-06');
  });
});

/** Ein Darlehens-Dialog aus Feldwerten - nur was saveLoanFromPanel() liest. */
function darlehensPanel(werte) {
  const felder = Object.fromEntries(Object.entries(werte).map(([id, value]) => [
    `#${id}`,
    typeof value === 'object' ? { id, ...value } : { id, value, validity: { badInput: false } },
  ]));
  return { querySelector: (sel) => felder[sel] ?? null, querySelectorAll: () => [] };
}

async function speichere(werte, { loan = null } = {}) {
  const sent = [];
  const marks = [];
  const apiBefore = globalThis.__apiStub;
  const yuvomiBefore = global.window.yuvomi;
  const saved = { ...budgetUi.state };
  const write = async (url, body) => { sent.push([url, body]); return { data: {} }; };
  globalThis.__apiStub = {
    post: write, put: write,
    get: async (url) => ({ data: url === '/budget/loans' ? { loans: [], summary: {} } : (url.startsWith('/budget/summary') ? {} : []) }),
  };
  globalThis.__reportFieldError = (input, message) => marks.push([input.id, message]);
  global.window.yuvomi = { ...yuvomiBefore, showToast() {} };
  budgetUi.renderBodyForTest({ querySelector: () => null, querySelectorAll: () => [] });
  try {
    await budgetUi.saveLoanFromPanel(darlehensPanel({
      'lm-borrower': 'Bank', 'lm-title': 'Autokredit', 'lm-start': '2026-10', 'lm-notes': '',
      'lm-amount': '1200', 'lm-installments': '12', 'lm-direction': 'borrowed', ...werte,
    }), { disabled: false, textContent: '' }, { loan });
    return { sent, marks };
  } finally {
    Object.assign(budgetUi.state, saved);
    globalThis.__apiStub = apiBefore;
    global.window.yuvomi = yuvomiBefore;
    delete globalThis.__reportFieldError;
  }
}

test('#1631: der Dialog hat EIN optionales Feld fuer den Faelligkeitstag, 1 bis 31', () => {
  const neu = markupOf(budgetUi.loanFormFields(null, { startMonth: '2026-03' }));
  const feld = neu.match(/<input[^>]*id="lm-due-day"[^>]*>/)?.[0] ?? '';
  assert.equal([...neu.matchAll(/id="lm-due-day"/g)].length, 1, 'genau ein Feld');
  assert.match(feld, /type="number"/);
  assert.match(feld, /min="1" max="31"/);
  assert.match(feld, /step="1"/);
  assert.match(feld, /\svalue(?=[\s>])/, 'neu: leer, also kein Tag');
  assert.match(neu, /<label class="form-label" for="lm-due-day">budget\.loanDueDayLabel<\/label>/,
    'beschriftet und ohne Pflichtzeichen');
  assert.match(feld, /aria-describedby="lm-due-day-hint"/);
  assert.match(neu, /id="lm-due-day-hint">budget\.loanDueDayHint</);

  const bestehend = markupOf(budgetUi.loanFormFields(
    { id: 1, title: 'Auto', borrower: 'Bank', total_amount: 1200, installment_count: 12, start_month: '2025-01', due_day: 27 },
    { startMonth: '2026-03' },
  ));
  assert.match(bestehend, /id="lm-due-day"[^>]*value="27"/, 'Bearbeiten zeigt den gespeicherten Tag');
});

test('Budget 2c: Bearbeiten zeigt Richtung und Gegenueber des gespeicherten Darlehens', () => {
  const geliehen = markupOf(budgetUi.loanFormFields(
    { id: 2, title: 'Auto', borrower: 'Hausbank', direction: 'borrowed', total_amount: 1200, installment_count: 12, start_month: '2025-01' },
    { startMonth: '2026-03' },
  ));
  assert.match(geliehen, /<input [^>]*id="lm-borrower"[^>]*value="Hausbank"/, 'das Gegenueber steht im Feld');
  assert.match(geliehen, /<option value="borrowed" selected>/, 'die Richtung "geliehen" ist gewaehlt');
  assert.doesNotMatch(geliehen, /<option value="lent" selected>/);

  const verliehen = markupOf(budgetUi.loanFormFields(
    { id: 3, title: 'Rad', borrower: 'Mia', direction: 'lent', total_amount: 300, installment_count: 3, start_month: '2025-01' },
    { startMonth: '2026-03' },
  ));
  assert.match(verliehen, /<option value="lent" selected>/);
  assert.doesNotMatch(verliehen, /<option value="borrowed" selected>/);
});

test('Budget 2c: der Kategorie-Manager zeichnet sein Element in den Dialog', async () => {
  const { openCategoryManager } = await import('../public/pages/budget/dialogs/category-manager.ts');
  const g = /** @type {any} */ (globalThis);
  /** @type {any} */
  let opts = null;
  g.__openModal = (/** @type {any} */ o) => { opts = o; };
  try { openCategoryManager(); } finally { delete g.__openModal; }
  assert.ok(opts, 'der Dialog wurde geoeffnet');
  assert.match(mountedMarkup(opts), /<yuvomi-category-manager><\/yuvomi-category-manager>/);
});

test('#1631: Speichern schickt den Tag als Zahl, ein leeres Feld als null', async () => {
  const mit = await speichere({ 'lm-due-day': '27' });
  assert.equal(mit.sent.length, 1);
  assert.equal(mit.sent[0][0], '/budget/loans');
  assert.strictEqual(mit.sent[0][1].due_day, 27);
  assert.deepEqual(mit.marks, []);

  const leer = await speichere({ 'lm-due-day': '' });
  assert.strictEqual(leer.sent[0][1].due_day, null);

  // Bearbeiten: ein geleertes Feld nimmt den Tag wieder weg - null, nicht "fehlt".
  const weg = await speichere({ 'lm-due-day': '' }, { loan: { id: 4, total_amount: 1200, due_day: 27 } });
  assert.equal(weg.sent[0][0], '/budget/loans/4');
  assert.ok('due_day' in weg.sent[0][1]);
  assert.strictEqual(weg.sent[0][1].due_day, null);
});

test('#1631: ein ungueltiger Tag wird am Feld gemeldet und nicht gesendet', async () => {
  for (const value of ['0', '32', '1.5', '-1']) {
    const out = await speichere({ 'lm-due-day': value });
    assert.deepEqual(out.sent, [], `"${value}" geht nicht an den Server`);
    assert.deepEqual(out.marks, [['lm-due-day', 'budget.loanDueDayInvalid']], `"${value}" steht am Feld`);
  }
  // Unlesbares ("abc") liefert ein type=number-Feld als '' mit badInput.
  const unlesbar = await speichere({ 'lm-due-day': { value: '', validity: { badInput: true } } });
  assert.deepEqual(unlesbar.sent, []);
  assert.deepEqual(unlesbar.marks, [['lm-due-day', 'budget.loanDueDayInvalid']]);
});

test('#1631: die Absage des Servers zu einem ungueltigen Tag steht am Feld, im Satz der Oberflaeche', () => withOnline(() => {
  const err = { status: 400, message: SERVER_SENTENCE, data: { error: SERVER_SENTENCE, code: 400, reason: 'loan_due_day_invalid' } };
  assert.deepEqual(budgetUi.loanSaveError(err), { fields: '#lm-due-day', message: 'budget.loanDueDayInvalid' });
}));

test('#1631: die neuen Saetze stehen in jeder Sprache, uebersetzt und mit ihrem Platzhalter', () => {
  const dir = new URL('../public/locales/', import.meta.url);
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.ok(files.length >= 26, `zu wenige Sprachdateien gelesen (${files.length})`);
  const locales = new Map(files.map((name) => [name, JSON.parse(readFileSync(new URL(name, dir), 'utf8')).budget]));
  for (const key of ['loanDueDayLabel', 'loanDueDayHint', 'loanDueDayInvalid', 'loanPaymentAddedOnToast']) {
    for (const [name, budgetKeys] of locales) {
      const text = budgetKeys[key];
      assert.ok(typeof text === 'string' && text.trim().length > 0, `${name}: budget.${key} fehlt`);
      assert.doesNotMatch(text, /[–—]/, `${name}: budget.${key} traegt einen Gedankenstrich`);
      if (key === 'loanPaymentAddedOnToast') assert.match(text, /\{\{date\}\}/, `${name}: der Platzhalter fehlt`);
      if (name === 'de.json' || name === 'en.json') continue;
      assert.notEqual(text, locales.get('de.json')[key], `${name}: budget.${key} ist der deutsche Satz`);
      assert.notEqual(text, locales.get('en.json')[key], `${name}: budget.${key} ist der englische Satz`);
    }
  }
});
test('#1593: Unterkategorien zeigen den Gesamtwert und folgen der bekannten Reihenfolge', () => {
  const state = budgetUi.state;
  const previous = { ...state };
  // Knopf und Vergleichszeile an der Kaskade: test:budget-dialogs (Budget PR 3c).
  const scales = (html, kind) =>
    [...html.matchAll(new RegExp(
      `class="budget-bar-row__fill budget-bar-row__fill--${kind}"\\s+style="--bar-scale:([\\d.]+)[^"]*"`,
      'g',
    ))].map((match) => Number(match[1]));

  const barRow = (html, key) => html.match(
    new RegExp(`<button\\b[^>]*data-subcategory-filter="${key}"[\\s\\S]*?</button>`)
  )?.[0] ?? '';

  try {
    Object.assign(state, {
      currency: 'EUR',
      categoryFilter: 'housing',
      subcategoryFilter: null,
      responsibleFilterId: 10,
      meta: {
        expenseCategories: [{ key: 'housing', name: 'Abitazione' }],
        incomeCategories: [],
        subcategories: { housing: [{ key: 'rent_mortgage' }, { key: 'utilities' }] },
      },
      entries: [
        { category: 'housing', subcategory: 'utilities', amount: -100, responsible_users: [{ id: 10 }] },
        { category: 'housing', subcategory: 'rent_mortgage', amount: -700, responsible_users: [{ id: 10 }] },
        { category: 'housing', subcategory: 'utilities', amount: -1000, responsible_users: [{ id: 20 }] },
        { category: 'housing', subcategory: 'utilities', amount: -300, is_pending: true, responsible_users: [{ id: 10 }] },
      ],
      summary: {
        byCategory: [{ category: 'housing', income: 0, expenses: -1800, total: -1800 }],
      },
    });

    const expensesHtml = budgetUi.renderSubcategoryBreakdowns();
    assert.match(expensesHtml, /aria-labelledby="budget-subcategory-housing"/);
    assert.match(expensesHtml, /id="budget-subcategory-housing"/);
    assert.match(expensesHtml, /budget-chart-block__total">[^<]*800,00/);
    assert.deepEqual(scales(expensesHtml, 'expenses'), [0.875, 0.125]);
    assert.doesNotMatch(barRow(expensesHtml, 'utilities'), /400,00/, 'offene Buchungen zaehlen nicht in den Balkenbetrag');
    assert.match(barRow(expensesHtml, 'utilities'), /100,00/);
    const rows = [...expensesHtml.matchAll(/<button\b[\s\S]*?<\/button>/g)].map(([html]) => html);
    assert.equal(rows.length, 2);
    for (const html of rows) assert.doesNotMatch(html, /<div\b/, 'Buttons must not contain div elements');
    assert.ok(expensesHtml.indexOf('data-subcategory-filter="rent_mortgage"')
      < expensesHtml.indexOf('data-subcategory-filter="utilities"'));

    Object.assign(state, {
      categoryFilter: 'salary',
      responsibleFilterId: null,
      meta: {
        expenseCategories: [],
        incomeCategories: [{ key: 'salary', name: 'Stipendio' }],
        subcategories: { salary: [{ key: 'main' }, { key: 'bonus' }] },
      },
      entries: [
        { category: 'salary', subcategory: 'main', amount: 900 },
        { category: 'salary', subcategory: 'bonus', amount: 300 },
      ],
      summary: {
        byCategory: [{ category: 'salary', income: 1200, expenses: 0, total: 1200 }],
      },
    });

    const incomeHtml = budgetUi.renderSubcategoryBreakdowns();

    assert.match(incomeHtml, /budget-chart-block__total">[^<]*1\.200,00/);
    const _scales = scales(incomeHtml, 'income');
    assert.deepEqual(_scales, [0.75, 0.25]);

    assert.match(incomeHtml, /budget-bar-row__fill budget-bar-row__fill--income/);
    assert.doesNotMatch(incomeHtml, /budget-bar-row__fill budget-bar-row__fill--expenses/);
  } finally {
    Object.assign(state, previous);
  }
});

/* Der Anteil an der Gesamtsumme steht wie in der Statistik leise HINTER dem
 * Betrag (`budget-bar-row__share`) und nur bei Ausgaben. Kategorien rechnen
 * gegen die Summe ihres Blocks, Unterkategorien gegen die ihrer Kategorie. */
const shareTexts = (html) => [...html.matchAll(/<span class="budget-bar-row__share">([^<]*)<\/span>/g)]
  .map((m) => m[1]);

test('Anteil hinter dem Betrag: Ausgabenkategorien rechnen gegen die Summe der Ausgaben', () => {
  const html = budgetUi.renderCategoryBars(kategorien());
  const expensesTotal = 1620.99 + 482.75 + 371.4 + 234.98;
  const expensesBlock = html.match(/<section class="budget-chart-block budget-chart-block--expenses[\s\S]*?<\/section>/)[0];
  const incomeBlock = html.match(/<section class="budget-chart-block budget-chart-block--income[\s\S]*?<\/section>/)[0];

  assert.deepEqual(
    shareTexts(expensesBlock).map((text) => Number.parseInt(text, 10)),
    [1620.99, 482.75, 371.4, 234.98].map((v) => Math.round((v / expensesTotal) * 100)),
    'Anteil an der Summe der Ausgaben, nicht an Einnahmen plus Ausgaben',
  );
  for (const text of shareTexts(expensesBlock)) assert.match(text, /^\d+\s?%$/, 'Prozentformat der Sprache');
  assert.deepEqual(shareTexts(incomeBlock), [], 'bei Einnahmen steht kein Anteil - wie in der Statistik');

  for (const row of expensesBlock.match(/<button\b[\s\S]*?<\/button>/g)) {
    assert.match(row, /<span class="budget-bar-row__amount">[^<]*<span class="budget-bar-row__share">[^<]*<\/span><\/span>/,
      'der Anteil steht im Betragsfeld, hinter dem Betrag');
    const track = row.match(/<span class="budget-bar-row__track"[\s\S]*?<\/span>\s*<\/span>/)[0];
    assert.doesNotMatch(track, /__share/, 'die Bahn bleibt, wie sie ist');
    const label = row.match(/<span class="budget-bar-row__label"[\s\S]*?<\/span>/)[0];
    assert.doesNotMatch(label, /__share/, 'der Anteil steht nicht beim Namen');
  }
});

test('Anteil hinter dem Betrag: sharePercent ist eine Stelle fuer Uebersicht und Statistik', async () => {
  const { sharePercent } = await import('../public/utils/money.ts');
  assert.match(sharePercent(25, 100), /^25\s?%$/);
  assert.match(sharePercent(-25, -100), /^25\s?%$/, 'das Vorzeichen spielt keine Rolle');
  assert.match(sharePercent(1, 999), /^<1\s?%$/, 'unter einem halben Prozent steht "<1 %", nicht "0 %"');
  assert.match(sharePercent(0, 100), /^0\s?%$/);
  assert.match(sharePercent(5, 0), /^0\s?%$/, 'eine leere Summe teilt nicht durch null');
  assert.doesNotMatch(sharePercent(5, 0), /NaN|Infinity/);

  // Die Uebersicht maskiert den Text ("<" gehoert escaped).
  const html = budgetUi.renderCategoryBars([
    { category: 'rent', income: 0, expenses: -999, total: -999 },
    { category: 'coffee', income: 0, expenses: -1, total: -1 },
  ]);
  const texts = shareTexts(html);
  assert.match(texts[1], /^&lt;1\s?%$/);
});

test('Anteil hinter dem Betrag: Ausgaben-Unterkategorien rechnen gegen die Summe ihrer Kategorie', () => {
  const state = budgetUi.state;
  const previous = { ...state };
  try {
    Object.assign(state, {
      currency: 'EUR',
      categoryFilter: 'housing',
      subcategoryFilter: null,
      responsibleFilterId: null,
      meta: {
        expenseCategories: [{ key: 'housing', name: 'Abitazione' }],
        incomeCategories: [{ key: 'salary', name: 'Stipendio' }],
        subcategories: {
          housing: [{ key: 'rent_mortgage' }, { key: 'utilities' }],
          salary: [{ key: 'main' }, { key: 'bonus' }],
        },
      },
      entries: [
        { category: 'housing', subcategory: 'rent_mortgage', amount: -900 },
        { category: 'housing', subcategory: 'utilities', amount: -300 },
        { category: 'other', subcategory: 'x', amount: -5000 },
        { category: 'salary', subcategory: 'main', amount: 900 },
        { category: 'salary', subcategory: 'bonus', amount: 300 },
      ],
      summary: { byCategory: [{ category: 'housing', income: 0, expenses: -1200, total: -1200 }] },
    });
    const html = budgetUi.renderSubcategoryBreakdowns();
    assert.deepEqual(shareTexts(html).map((text) => Number.parseInt(text, 10)), [75, 25],
      'Anteil an der Kategorie, Buchungen anderer Kategorien zaehlen nicht mit');
    assert.doesNotMatch(html.match(/<span class="budget-bar-row__track"[\s\S]*?<\/span>\s*<\/span>/)[0], /__share/);

    state.categoryFilter = 'salary';
    assert.deepEqual(shareTexts(budgetUi.renderSubcategoryBreakdowns()), [], 'bei Einnahmen steht kein Anteil');
  } finally {
    Object.assign(state, previous);
  }
});

// ---------------------------------------------------------------------------
// Entscheidung R17 (E4): die Uebersicht zeigt "Geplant · n" und "Gebucht"
// ---------------------------------------------------------------------------

/* Im laufenden Monat standen die Zeilen mit einem Datum nach heute oben in der
 * EINEN absteigenden Liste: 11 von 23 in der Demo, die erste gebuchte Buchung
 * bei y=878 von 800 (1280x800), keine einzige Tatsache im ersten Bild. */
test('R17/E4: splitLedger trennt Geplantes von Gebuchtem und stellt das Naechste nach vorn', () => {
  const heute = '2026-10-07';
  const rows = [
    zeile({ id: 1, date: '2026-10-19' }),
    zeile({ id: 2, date: '2026-10-08' }),
    zeile({ id: 3, date: '2026-10-07' }),
    zeile({ id: 4, date: '2026-10-05', is_pending: 1 }),
    zeile({ id: 5, date: '2026-10-01' }),
  ];
  const { planned, booked } = budgetUi.splitLedger(rows, heute);
  assert.deepEqual(planned.map((e) => e.id), [4, 2, 1], 'geplant: Datum nach heute ODER noch erwartet - aufsteigend, das Naechste zuerst');
  assert.deepEqual(booked.map((e) => e.id), [3, 5], 'gebucht: der Rest in der Reihenfolge der Liste; heute zaehlt als passiert');
  assert.deepEqual(rows.map((e) => e.id), [1, 2, 3, 4, 5], 'die Eingabe bleibt unveraendert');
});

// ---------------------------------------------------------------------------
// Statistik (Critique R17): Kategoriezeilen auf dem Lesemass, Zukunft
// gestrichelt mit Heute-Marke, mobil ein hoeheres Diagramm, Leerzustand mit
// Handlung.
// ---------------------------------------------------------------------------

test('R17: die Kurve teilt sich am heutigen Tag - nur wenn der Zeitraum eine Zukunft hat', async () => {
  const { __test: st } = await import('../public/pages/budget/stats.ts');
  const days = ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04'];
  assert.equal(st.futureStartIndex(days, '2026-10-02'), 1, 'der letzte Tag bis heute ist der Teilungspunkt');
  assert.equal(st.futureStartIndex(days, '2026-10-01'), 0);
  assert.equal(st.futureStartIndex(days, '2026-10-04'), -1, 'heute ist der letzte Tag: keine Zukunft');
  assert.equal(st.futureStartIndex(days, '2026-11-15'), -1, 'ein vergangener Monat bleibt eine durchgezogene Kurve');
  assert.equal(st.futureStartIndex(days, '2026-09-30'), -1, 'ein kuenftiger Monat hat keine Vergangenheit zu trennen');
  assert.equal(st.futureStartIndex([], '2026-10-02'), -1);
  // Luecken in der Reihe (Wochenraster): der letzte Punkt bis heute.
  assert.equal(st.futureStartIndex(['2026-10-01', '2026-10-08', '2026-10-15'], '2026-10-10'), 1);

  // Die gezeichnete Teilung (Zukunft punktiert, Heute-Marke, Jahr ohne Teilung): test:budget-stats-page.
});

test('Verlauf: die Legende nennt den Wert des Heute-Punkts, der Rest steht als geplant daneben (Re-Critique 2026-10-17)', async () => {
  const { __test: st } = await import('../public/pages/budget/stats.ts');
  // Aufsummiert, heute ist Tag 3 von 5: Punkt 2.712, ganzer Monat 3.046,11.
  const raw = [2000, 500, 212, 0, 334.11];
  let acc = 0;
  const cum = raw.map((v) => (acc += v));
  const laufend = st.trendLegendFigures(cum, raw, 2, true);
  assert.equal(laufend.value, 2712, 'die Legende liest denselben Wert wie der beschriftete Punkt');
  assert.equal(laufend.planned, 334.11, 'was danach eingetragen ist, steht getrennt');
  assert.equal(Math.round(laufend.total * 100) / 100, 3046.11, 'der Vergleich mit dem Vorzeitraum rechnet weiter mit dem ganzen Zeitraum');
  const vorbei = st.trendLegendFigures(cum, raw, 4, false);
  assert.equal(Math.round(vorbei.value * 100) / 100, 3046.11, 'ein abgeschlossener Zeitraum nennt seine Summe');
  assert.equal(vorbei.planned, 0);
  // Legende, Marke und Ableselinie am gezeichneten Verlauf: test:budget-stats-page.
});

test('R17: mobil rechnet der Verlauf auf einer hoeheren Flaeche (mindestens 160px bei 390px Fenster)', async () => {
  const { __test: st } = await import('../public/pages/budget/stats.ts');
  // 390px Fenster: 358px Karte, davon 34px Achsenpolster - das SVG ist 324px breit.
  const height = 324 * st.TREND_CHART_NARROW.H / st.TREND_CHART_NARROW.W;
  assert.ok(height >= 160, `das Diagramm stuende bei ${Math.round(height)}px (vorher 108)`);
  // Flaeche, Seitenverhaeltnis und Punkte am gezeichneten Verlauf: test:budget-stats-page.
});

test('#1775: der Eintrag aus dem Leerzustand der Statistik landet im gezeigten Zeitraum', () => {
  const { newEntryDefaultDate } = budgetUi;
  // Die Statistik zeigt den leeren Maerz, die Buchungsliste steht im Oktober.
  assert.equal(newEntryDefaultDate({ from: '2026-03-01', to: '2026-03-31' }, '2026-10', '2026-10-07'), '2026-03-01',
    'ein vergangener Monat: sein Erster, nicht der Monat der Liste');
  assert.equal(newEntryDefaultDate({ from: '2026-03-02', to: '2026-03-08' }, '2026-10', '2026-10-07'), '2026-03-02',
    'eine Woche: ihr erster Tag');
  assert.equal(newEntryDefaultDate({ from: '2026-01-01', to: '2026-12-31' }, '2026-03', '2026-10-07'), '2026-10-07',
    'enthaelt der Zeitraum heute, bleibt es heute');
  assert.equal(newEntryDefaultDate(null, '2026-03', '2026-10-07'), '2026-03-01',
    'ohne Zeitraum gilt weiter der Monat der Buchungsliste (FAB, Kopf-Knopf)');
  assert.equal(newEntryDefaultDate(null, '2026-10', '2026-10-07'), '2026-10-07');
  // Verdrahtung (Leerzustand -> Dialog mit dem Datum des gezeigten Zeitraums): test:budget-stats-page.
});

/* #1775 (Review): die Statistik laedt bei jedem Schritt neu, ohne auf die
 * vorige Ladung zu warten, und schrieb jede Antwort in denselben `view`. Kam
 * die AELTERE Antwort spaeter, stand ihr Zeitraum unter dem Kopf des neueren.
 * Gefahren wird die echte fetchStats() mit Antworten in vertauschter Folge. */
test('#1775: eine ueberholte Statistik-Antwort ueberschreibt den neueren Zeitraum nicht', async () => {
  const { __test } = await import('../public/pages/budget/stats.ts');
  const view = __test.statsView();
  const saved = { ...view };
  const savedStub = globalThis.__apiStub;
  const pending = new Map();
  globalThis.__apiStub = {
    get: (url) => new Promise((resolve) => {
      const anchor = /anchor=([\d-]+)/.exec(url)[1];
      pending.set(anchor, () => resolve({ data: { from: anchor, to: anchor, categories: [] } }));
    }),
  };
  const settle = async (anchor) => { pending.get(anchor)(); await new Promise((r) => setTimeout(r, 0)); };
  try {
    Object.assign(view, { range: 'month', ctx: { budgetMode: 'shared' }, data: null, prev: null, error: false });
    view.anchor = '2026-03-01';
    const older = __test.fetchStats();
    view.anchor = '2026-04-01';
    const newer = __test.fetchStats();
    // Die juengere Ladung antwortet zuerst (samt ihrem Vorzeitraum) ...
    await settle('2026-04-01');
    await settle('2026-03-31');
    assert.equal(await newer, true);
    assert.equal(view.data.from, '2026-04-01');
    // ... die aeltere danach: sie darf nichts mehr schreiben.
    await settle('2026-03-01');
    await settle('2026-02-28');
    assert.equal(await older, false, 'die ueberholte Ladung meldet sich als ueberholt');
    assert.equal(view.data.from, '2026-04-01', 'unter dem April-Kopf steht weiter der April');
    assert.equal(view.prev.from, '2026-03-31');
  } finally {
    Object.assign(view, saved);
    globalThis.__apiStub = savedStub;
  }
});

test('transfer category bars stay outside income and expense blocks', () => {
  const rows = [{ category: '__saving__', income: 0, expenses: 0, total: 0, transfers: 10 }];
  const blocks = budgetUi.categoryBlocks(rows);
  assert.deepEqual(blocks.expenses, []);
  assert.deepEqual(blocks.income, []);
  assert.deepEqual(blocks.transfers, [{ category: '__saving__', amount: 10 }]);
  const html = budgetUi.renderCategoryBars(rows);
  assert.match(html, /budget-chart-block--transfers/);
  assert.doesNotMatch(html, /budget-chart-block--expenses|budget-chart-block--income/);
});

test('the Savings chart filter selects the stored subcategory and preserves household category identity', () => {
  const previous = { ...budgetUi.state };
  try {
    Object.assign(budgetUi.state, { entries: [
      { id: 1, category: 'financial_other', subcategory: 'saving', amount: -100 },
      { id: 2, category: 'saving', subcategory: '', amount: -20 },
      { id: 3, category: 'financial_other', subcategory: 'bank_fees', amount: -5 },
      { id: 4, category: '__private__', subcategory: '', amount: -10, details_hidden: true },
    ], responsibleFilterId: null, subcategoryFilter: null, categoryFilter: '__saving__' });
    assert.deepEqual(budgetUi.visibleEntries().map(e => e.id), [1]);
    budgetUi.state.categoryFilter = 'saving';
    assert.deepEqual(budgetUi.visibleEntries().map(e => e.id), [2]);
    budgetUi.state.categoryFilter = 'financial_other';
    assert.deepEqual(budgetUi.visibleEntries().map(e => e.id), [3]);
  } finally { Object.assign(budgetUi.state, previous); }
});

test('transfer category changes replace subcategory options and deletion delegates before closing the editor', async () => {
  const { wireTransferForm } = await import('../public/pages/budget/dialogs/transfer.ts');
  const listeners = new Map();
  let optionHtml = '', clears = 0, closed = 0;
  const element = (id, value = '') => ({ value,
    addEventListener(type, listener) { listeners.set(`${id}:${type}`, listener); } });
  const category = element('category', 'financial_other');
  const select = element('subcategory');
  // Seit Budget PR 2c zeichnet draw() die Optionen: ein replaceChildren mit dem fertigen Fragment.
  Object.assign(select, { ownerDocument: litDocument });
  select.replaceChildren = (/** @type {unknown[]} */ ...n) => { clears++; optionHtml = nodesMarkup(n); };
  const elements = {
    '#bt-category': category, '#bt-subcategory': select, '#bt-subcategory-group': {},
    '#bt-recurring': element('recurring'), '#bt-delete': element('delete'),
    '#bt-from': element('from'), '#bt-to': element('to'), '#bt-title': element('title'), '#bt-amount': element('amount'),
    '#bt-interval': element('interval', 'monthly'), '#bt-interval-count': element('interval-count', '1'), '#bt-interval-unit': {},
  };
  const previousClose = globalThis.__closeModal;
  globalThis.__closeModal = () => { closed++; };
  const deleted = [];
  try {
    wireTransferForm({ querySelector: selector => elements[selector] }, {
      transfer: { id: 12, subcategory: 'saving' },
      subcategories: { financial_other: [{ key: 'saving', name: 'Savings' }],
        other: [{ key: 'one', name: 'One' }, { key: 'two', name: 'Two' }] },
      readOnly: () => false, onSaved() {}, onError() {}, onDelete: async id => { deleted.push(id); },
    });
    assert.equal(select.value, 'saving');
    assert.equal(select.required, false);
    category.value = 'other';
    listeners.get('category:change')();
    assert.equal(clears, 2);
    assert.doesNotMatch(optionHtml, /value="saving"/);
    assert.match(optionHtml, /value="one"/);
    assert.match(optionHtml, /value="two"/);
    assert.equal(select.required, true);
    assert.equal(select.value, '');
    await listeners.get('delete:click')();
    assert.deepEqual(deleted, [12]);
    assert.equal(closed, 0, 'the deletion confirmation can cancel without losing the editor');
  } finally {
    if (previousClose === undefined) delete globalThis.__closeModal;
    else globalThis.__closeModal = previousClose;
  }
});

/* EINE LEITZAHL JE GELD-REITER (Critique R18, 2026-10-07). Gemessen 390x844:
 * das groesste Element jedes Geld-Bildschirms war das Wort "Budget" (34px), der
 * Saldo stand in 18px. Jetzt fuehrt je Reiter EINE Zahl auf einer Display-Stufe:
 * Saldo, Nettovermoegen, Restschuld, Monatskosten. Die Stufe folgt der Laenge,
 * damit "175.444,93 €" und "CHF 175'444.93" bei 390px nicht umbrechen (im
 * Browser gemessen: 252 bzw. 251px Textende vor dem Pfeil bei 346px). */
test('R18: je Geld-Reiter fuehrt EINE Zahl, mobil in der Kurzzeile und in der Kennzahl-Reihe', async () => {
  const { leadStep, leadCardClass } = await import('../public/utils/metric-card.ts');
  const { glanceLeadClass, metricGlanceHtml } = await import('../public/utils/metric-glance.ts');
  // Die Stufe folgt der Zeichenzahl des fertigen Werts.
  assert.equal(leadStep('2.503,89 €'), '');
  assert.equal(leadStep('175.444,93 €'), 'long');
  assert.equal(leadStep('-175.444,93 €'), 'long');
  assert.equal(leadStep('CHF 175’444.93'), 'xlong');
  assert.equal(leadStep('MX$ 175,444,933.00'), 'xxlong');
  // R23 (D12): die Zeichenzahl entscheidet nur noch die Viererreihe (Layout),
  // nicht mehr die Schrift - EINE Stufe je Ort, kleiner nur bei Ueberlauf.
  assert.equal(leadCardClass('175.444,93 €'), 'metric-card--lead');
  assert.equal(glanceLeadClass('MX$ 175,444,933.00'), 'budget-glance--lead');
  assert.equal(glanceLeadClass('2.503,89 €'), 'budget-glance--lead');
  // Ohne `lead` bleibt die Kurzzeile, wie sie war (Inventar, Haushaltshilfe, Aufteilung).
  assert.match(metricGlanceHtml({ label: 'a', value: '3' }), /<div class="row-carrier budget-glance">/);
  assert.match(metricGlanceHtml({ label: 'a', value: '175.444,93 €', lead: true }),
    /<div class="row-carrier budget-glance budget-glance--lead">/);

  // Uebersicht: Saldo fuehrt - in der Kurzzeile und als Karte; die Reihe weiss es.
  const html = uebersicht({ month: monthKey(0), entries: [zeile()], summary: summe });
  assert.match(html, /<div class="row-carrier budget-glance budget-glance--fold budget-glance--lead[^"]*">\s*<button[^>]*id="budget-balance-more"/);
  assert.match(html, /<div class="metric-grid metric-grid--led">/);
  const leads = html.match(/class="metric-card [^"]*metric-card--lead\b[^"]*"/g) ?? [];
  assert.equal(leads.length, 1, 'genau EINE Karte fuehrt');
  assert.match(leads[0], /metric-card--balance-/, 'und es ist der Saldo');
  // "Nur Ausgaben": eine einzige Karte, niemand tritt zurueck.
  const nur = uebersicht({ month: monthKey(0), entries: [zeile()], summary: summe, expensesOnly: true });
  assert.doesNotMatch(nur, /metric-grid--led/);

  // Darlehen und Abos.
  const vorher = { loans: budgetUi.state.loans };
  try {
    budgetUi.state.loans = {
      loans: [{ id: 1, status: 'active' }],
      summary: { active_count: 2, remaining_principal: 175444.93, has_interest: true, remaining_installments: 12, paid_amount: 500 },
    };
    const loans = budgetUi.renderLoansPage();
    assert.match(loans, /budget-glance--lead budget-glance--everywhere">/, 'Darlehen: die Restschuld fuehrt die Kurzzeile, in jeder Breite (R24 E2)');
    assert.match(loans, /budget-glance__label">budget\.loanRemainingPrincipal</);
    assert.doesNotMatch(loans, /metric-card/, 'keine Karten mehr daneben');
  } finally {
    budgetUi.state.loans = vorher.loans;
  }
  const abosVorher = abosGlance.state.summary;
  try {
    abosGlance.state.summary = { active_count: 2, monthly_total: 40, monthly_budget: 100, remaining_budget: 60, base_currency: 'EUR' };
    const abos = markupOf(abosGlance.renderSummary());
    assert.match(abos, /budget-glance--lead budget-glance--everywhere">/, 'Abos: die Monatskosten fuehren die Kurzzeile, in jeder Breite (R24 E2)');
    assert.doesNotMatch(abos, /metric-card/, 'keine Karten mehr daneben');
  } finally {
    abosGlance.state.summary = abosVorher;
  }
  // Was panel.css daraus rechnet (Stufen, data-fit, Seitenspalte): test:budget-cascade.
});

test('R23 D12: die Leitzahl wird nur kleiner, wenn sie nicht passt (fitMetricLeads)', async () => {
  const { fitMetricLeads } = await import('../public/utils/metric-card.ts');
  // Attrappe: eine Karte, deren Inhalt bei Title 1 (28) 40px, bei Title 2
  // (22) 10px ueberlaeuft und bei Title 3 passt - und eine, die gleich passt.
  const card = (overflowBySteps) => {
    const value = {
      attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; },
      closest: () => box,
    };
    const box = {
      isConnected: true, clientWidth: 300,
      get scrollWidth() { return 300 + overflowBySteps[Number(value.attrs['data-fit'] ?? 0)]; },
      querySelector: () => value,
    };
    return { value, box };
  };
  const zuLang = card([40, 10, 0]);
  const passt = card([0, 0, 0]);
  const observed = [];
  let callback = null;
  const vorher = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { constructor(cb) { callback = cb; } observe(t) { observed.push(t); } unobserve() {} };
  try {
    fitMetricLeads({ querySelectorAll: () => [zuLang.value, passt.value] });
    assert.deepEqual(observed, [zuLang.box, passt.box], 'jede Leitzahl wird ueber ihren Traeger beobachtet');
    callback(observed.map((target) => ({ target })));
    assert.equal(zuLang.value.attrs['data-fit'], '2', 'zwei Stufen zurueck, bis sie passt');
    assert.equal(passt.value.attrs['data-fit'], undefined, 'was passt, bleibt in seiner Stufe');
    // Wird der Traeger breiter, misst er neu - von der vollen Stufe aus.
    zuLang.box.clientWidth = 400;
    callback([{ target: zuLang.box }]);
    assert.equal(zuLang.value.attrs['data-fit'], undefined, 'breiter: wieder die volle Stufe');
  } finally {
    globalThis.ResizeObserver = vorher;
  }
});

/* EINE DIAGRAMMSPRACHE (Critique R18, 2026-10-07). Gesehen: der Budget-Verlauf
 * ohne Flaeche, mit drei Strichmustern (durchgezogen, gestrichelt, punktiert),
 * "Heute" bei 390px durchgestrichen, dreimal das volle Datum unter einem Kopf,
 * der den Monat nennt, bis zu sieben Gitterlinien, der Ring mit leerer Mitte
 * neben einem Satz. */
test('R18 Verlauf: drei Gitterlinien, kurze Zeitachse, "Heute" an den Raendern buendig, Punktwerte stossen nie aneinander', async () => {
  const { __test: st } = await import('../public/pages/budget/stats.ts');
  // Ruhige Achse: Grundlinie, Mitte, Obergrenze - mit Luft ueber dem Spitzenwert.
  for (const max of [1, 7, 42, 950, 5550, 6000, 24503, 175444.93, 6000000]) {
    const axis = st.calmAxis(max);
    assert.equal(axis.steps, 2, `${max}: drei Linien heisst zwei Schritte`);
    assert.equal(axis.max, axis.step * 2);
    assert.ok(Number.isInteger(axis.step), `${max}: die Geldachse beschriftet ohne Nachkommastellen (${axis.step})`);
    assert.ok(axis.max >= max * 1.15 - 1e-6, `${max}: 15 % Luft fuer den Wert am hoechsten Punkt (${axis.max})`);
    assert.ok(axis.max <= Math.max(4, max * 1.75), `${max}: die Kurve fuellt die Flaeche (${axis.max})`);
  }
  assert.deepEqual(st.calmAxis(5550), { max: 7000, step: 3500, steps: 2 });

  // Zeitachse: der Tag allein, in der Schreibweise der Sprache; ueber eine
  // Monatsgrenze mit Monat; im Jahr der Monatsname ohne Jahr.
  assert.deepEqual(st.axisLabels(['2026-10-01', '2026-10-16', '2026-10-31']), ['1.', '16.', '31.'], 'de: Ordnungszahl mit Punkt, kein Jahr');
  assert.deepEqual(st.axisLabels(['2026-09-28', '2026-10-04']), ['28.9.', '4.10.'], 'eine Woche ueber die Monatsgrenze nennt den Monat');
  const year = st.axisLabels(['2026-01', '2026-06', '2026-12']);
  assert.equal(year.length, 3);
  for (const label of year) assert.doesNotMatch(label, /\d{2,4}/, `"${label}": kein Jahr unter einem Kopf, der es nennt`);
  assert.match(st.axisLabels(['2025-12', '2026-01'])[0], /25/, 'zwei Jahre: dann gehoert das Jahr dazu');
  assert.deepEqual(st.axisLabels([]), []);

  // "Heute" sitzt mittig ueber der Marke, an den Raendern buendig.
  const geo = st.TREND_CHART_NARROW;
  assert.equal(st.todayAnchor(300, geo), 'middle');
  assert.equal(st.todayAnchor(geo.PAD_L + 5, geo), 'start');
  assert.equal(st.todayAnchor(geo.W - geo.PAD_R - 5, geo), 'end');

  // Die Werte der beiden Punkte stossen nie aneinander und nie in die Achsenzeile.
  assert.deepEqual(st.markLabelPlan(5550, 2234, 7000), { income: 'above', expenses: 'below' });
  assert.deepEqual(st.markLabelPlan(1500, 4000, 7000), { income: 'below', expenses: 'above' }, 'die hoehere Serie steht oben, welche es auch ist');
  assert.deepEqual(st.markLabelPlan(5050, 100, 7000), { income: 'above', expenses: 'above' }, 'nah an der Grundlinie: der Wert weicht nach oben aus');
  assert.deepEqual(st.markLabelPlan(300, 100, 7000), { income: 'above', expenses: null }, 'kein Platz: ein Wert genuegt, Legende und Ableselinie nennen den anderen');
});

/* EIN STAND IST KEINE NACHRICHT (Critique R18, 2026-10-07): "Gruen an fast
 * jedem Kontostand". Gruen bleibt Veraenderungen und Einnahmen vorbehalten. */
// --------------------------------------------------------
// #1781: Blaettern, waehrend ein Monat laedt
// --------------------------------------------------------

/* DIE LETZTE ANFRAGE GEWINNT, NICHT DIE LETZTE ANTWORT. Gemessen am echten
 * loadMonth(), stepPeriod() und jumpToCurrentPeriod(), gegen Antworten, deren
 * Reihenfolge der Test in der Hand haelt: je Anfrage an `/budget?month=` EIN
 * Tor, das erst auf Zuruf aufgeht. Die Summen antworten sofort und nennen ihren
 * Monat - so ist sichtbar, wenn Liste und Summe aus zwei Monaten stammen. */
async function mitMonatsToren(start, fn) {
  const apiBefore = globalThis.__apiStub;
  const motionBefore = globalThis.__motionStub;
  const yuvomiBefore = global.window.yuvomi;
  const saved = { ...budgetUi.state };
  const gefragt = [];
  const tore = [];
  const blenden = [];
  const posts = [];
  globalThis.__apiStub = {
    get: (url) => {
      const liste = /^\/budget\?month=(\d{4}-\d{2})/.exec(url);
      if (liste) {
        gefragt.push(liste[1]);
        return new Promise((resolve, reject) => {
          tore.push({
            auf: () => resolve({ data: [{ id: 1, title: `Buchung ${liste[1]}`, amount: -1, date: `${liste[1]}-01` }] }),
            kaputt: () => reject(Object.assign(new Error('boom'), { status: 500 })),
          });
        });
      }
      const summe = /^\/budget\/summary\?month=(\d{4}-\d{2})/.exec(url);
      if (summe) return Promise.resolve({ data: { income: 0, expenses: 0, balance: 0, byCategory: [], month: summe[1] } });
      return Promise.resolve({ data: url === '/budget/loans' ? { loans: [], summary: {} } : [] });
    },
    post: async (url, body) => { posts.push([url, body]); return { data: { payment: { id: 55 } } }; },
  };
  globalThis.__motionStub = (name, host, opts) => blenden.push([name, opts?.direction]);
  global.window.yuvomi = { ...yuvomiBefore, showToast() {} };
  // Ein Container ohne #budget-body: renderBody() kehrt dort um, der Rest laeuft.
  budgetUi.renderBodyForTest({ querySelector: () => null, querySelectorAll: () => [] });
  Object.assign(budgetUi.state, {
    activeTab: 'transactions', month: start, entries: [], loadError: null, ledgerQuery: '',
    accountFilterId: null, budgetMode: 'household',
  });
  const auslaufen = () => new Promise((resolve) => setImmediate(resolve));
  /** Das n-te Tor (in Anfragereihenfolge) oeffnen und die Mikrotasks auslaufen lassen. */
  const oeffne = async (n, wie = 'auf') => {
    assert.ok(tore[n], `Vorbedingung: Anfrage ${n} wurde gestellt (gefragt: ${gefragt.join(', ')})`);
    tore[n][wie]();
    await auslaufen();
  };
  const stand = () => ({
    month: budgetUi.state.month,
    liste: budgetUi.state.entries.map((e) => e.title),
    summe: budgetUi.state.summary?.month ?? null,
    fehler: Boolean(budgetUi.state.loadError),
  });
  try {
    return await fn({ gefragt, oeffne, stand, blenden, posts, auslaufen });
  } finally {
    // Bricht ein Fall mittendrin ab, haengen seine Ladungen noch - und mit
    // ihnen der Merker des Moduls. Alle Tore auf, sonst faerbt ein roter Fall
    // die folgenden mit.
    for (const tor of tore) tor.auf();
    await auslaufen();
    Object.assign(budgetUi.state, saved);
    globalThis.__apiStub = apiBefore;
    globalThis.__motionStub = motionBefore;
    global.window.yuvomi = yuvomiBefore;
  }
}

const monatsStand = (month) => ({ month, liste: [`Buchung ${month}`], summe: month, fehler: false });
const MAI = monatsStand('2026-05');

test('#1781: eine ueberholte Antwort ueberschreibt den neueren Monat nicht', async () => {
  await mitMonatsToren('2026-03', async ({ oeffne, stand }) => {
    const april = budgetUi.loadMonth('2026-04');
    const mai = budgetUi.loadMonth('2026-05');
    await oeffne(1);
    const maiSchrieb = await mai;
    assert.deepEqual(stand(), MAI, 'Vorbedingung: der Mai steht');
    await oeffne(0);
    const aprilSchrieb = await april;
    assert.deepEqual(stand(), MAI, 'die spaete April-Antwort schreibt nichts mehr');
    assert.deepEqual([maiSchrieb, aprilSchrieb], [true, false], 'und die ueberholte Ladung meldet das ihrem Aufrufer');
  });
  // Gegenfall: in Anfragereihenfolge beantwortet, steht ebenfalls der juengste.
  await mitMonatsToren('2026-03', async ({ oeffne, stand }) => {
    const april = budgetUi.loadMonth('2026-04');
    const mai = budgetUi.loadMonth('2026-05');
    await oeffne(0);
    await oeffne(1);
    await Promise.all([april, mai]);
    assert.deepEqual(stand(), MAI);
  });
  // Und eine einzelne Ladung schreibt wie immer.
  await mitMonatsToren('2026-03', async ({ oeffne, stand }) => {
    const april = budgetUi.loadMonth('2026-04');
    await oeffne(0);
    assert.equal(await april, true);
    assert.deepEqual(stand(), monatsStand('2026-04'));
  });
});

test('#1781: ein spaet gescheiterter aelterer Abruf macht aus dem geladenen Monat keinen Ladefehler', async () => {
  await mitMonatsToren('2026-03', async ({ oeffne, stand }) => {
    const errors = mock.method(console, 'error', () => {});
    try {
      const april = budgetUi.loadMonth('2026-04');
      const mai = budgetUi.loadMonth('2026-05');
      await oeffne(1);
      await mai;
      await oeffne(0, 'kaputt');
      await april;
      assert.deepEqual(stand(), MAI);
      // Gegenfall: scheitert die JUENGSTE Ladung, steht der Fehler da - mit ihrem Monat.
      const juni = budgetUi.loadMonth('2026-06');
      await oeffne(2, 'kaputt');
      assert.equal(await juni, true);
      assert.deepEqual(stand(), { month: '2026-06', liste: [], summe: null, fehler: true });
    } finally {
      errors.mock.restore();
    }
  });
});

test('#3819: loadMonth aktualisiert Konten und household_rate gemeinsam mit dem Monat', async () => {
  const g = /** @type {any} */ (globalThis);
  const apiBefore = g.__apiStub;
  const saved = { ...budgetUi.state };
  const accountsBefore = budgetUi.state.accounts;
  let rate = 1.25;
  try {
    budgetUi.state.accounts = [{ id: 7, name: 'USD', currency: 'USD', household_rate: 1.0 }];
    budgetUi.state.budgetMode = 'household';
    budgetUi.state.accountFilterId = null;
    budgetUi.state.ledgerQuery = '';
    g.__apiStub = {
      get: (/** @type {string} */ url) => {
        if (url.startsWith('/budget/accounts')) {
          return Promise.resolve({
            data: {
              accounts: [{ id: 7, name: 'USD', currency: 'USD', household_rate: rate }],
              net_worth: 100,
              net_worth_approx: false,
              net_worth_rates_at: '2026-12-27T00:00:00Z',
              net_worth_by_currency: [],
            },
          });
        }
        if (url.startsWith('/budget/summary')) {
          return Promise.resolve({ data: { income: 0, expenses: 125, balance: -125, byCategory: [] } });
        }
        if (url === '/budget/loans') return Promise.resolve({ data: { loans: [], summary: {} } });
        return Promise.resolve({ data: [] });
      },
    };
    const loaded = await budgetUi.loadMonth('2026-12');
    assert.equal(loaded, true);
    assert.equal(budgetUi.state.accounts[0]?.household_rate, 1.25);
  } finally {
    budgetUi.state.accounts = accountsBefore;
    Object.assign(budgetUi.state, saved);
    g.__apiStub = apiBefore;
  }
});

test('#1781: zwei schnelle Schritte fuehren zwei Monate weiter, mit EINEM Bildwechsel', async () => {
  for (const swap of [true, false]) {
    await mitMonatsToren('2026-03', async ({ gefragt, oeffne, stand, blenden }) => {
      const erster = budgetUi.stepPeriod(1, { swap });
      const zweiter = budgetUi.stepPeriod(1, { swap });
      assert.deepEqual(gefragt, ['2026-04', '2026-05'], 'der zweite Schritt rechnet vom angefragten Monat, nicht vom gezeigten');
      await oeffne(0);
      await oeffne(1);
      await Promise.all([erster, zweiter]);
      assert.deepEqual(stand(), MAI);
      assert.deepEqual(blenden, swap ? [['swapContent', 1]] : [], 'der ueberholte Schritt blendet nicht');
    });
  }
});

test('#1781: vor und gleich zurueck landet auf dem Ausgangsmonat, egal welche Antwort zuletzt kommt', async () => {
  for (const reihenfolge of [[0, 1], [1, 0]]) {
    await mitMonatsToren('2026-03', async ({ gefragt, oeffne, stand }) => {
      const vor = budgetUi.stepPeriod(1);
      const zurueck = budgetUi.stepPeriod(-1);
      assert.deepEqual(gefragt, ['2026-04', '2026-03']);
      for (const n of reihenfolge) await oeffne(n);
      await Promise.all([vor, zurueck]);
      assert.deepEqual(stand(), monatsStand('2026-03'), `Antworten in der Reihenfolge ${reihenfolge.join(',')}`);
    });
  }
});

test('#1781: "Aktuell" waehrend eines Schritts fuehrt zum laufenden Monat und fragt nicht doppelt', async () => {
  const jetzt = budgetUi.currentMonth();
  const [y, m] = jetzt.split('-').map(Number);
  const plus = (n) => {
    const d = new Date(y, m - 1 + n, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };
  await mitMonatsToren(plus(2), async ({ gefragt, oeffne, stand, blenden }) => {
    const schritt = budgetUi.stepPeriod(-1);
    const aktuell = budgetUi.jumpToCurrentPeriod();
    const nochmal = budgetUi.jumpToCurrentPeriod();
    assert.deepEqual(gefragt, [plus(1), jetzt], 'der zweite Klick auf "Aktuell" hat sein Ziel schon angefragt');
    await oeffne(1);
    await oeffne(0);
    await Promise.all([schritt, aktuell, nochmal]);
    assert.deepEqual(stand(), monatsStand(jetzt));
    assert.deepEqual(blenden, [['swapContent', -1]], 'ein Bildwechsel, zurueck in Richtung des laufenden Monats');
  });
  // Gegenfall: ohne laufende Ladung ist "Aktuell" auf dem laufenden Monat ein
  // No-Op, und von woanders genau eine Anfrage.
  await mitMonatsToren(jetzt, async ({ gefragt }) => {
    await budgetUi.jumpToCurrentPeriod();
    assert.deepEqual(gefragt, []);
  });
  await mitMonatsToren(plus(-1), async ({ gefragt, oeffne, stand, blenden }) => {
    const aktuell = budgetUi.jumpToCurrentPeriod();
    assert.deepEqual(gefragt, [jetzt]);
    await oeffne(0);
    await aktuell;
    assert.deepEqual(stand(), monatsStand(jetzt));
    assert.deepEqual(blenden, [['swapContent', 1]]);
  });
});

test('#1781: ein Neuladen nach dem Schreiben folgt dem angefragten Monat, nicht dem noch gezeigten', async () => {
  const loan = {
    id: 7, title: 'Auto', installment_amount: 100, next_installment_number: 1,
    next_due_date: '2026-03-27', is_settled: false,
  };
  await mitMonatsToren('2026-03', async ({ gefragt, oeffne, stand, posts, auslaufen }) => {
    budgetUi.state.loans = { loans: [loan], summary: {} };
    const schritt = budgetUi.stepPeriod(1);
    const zahlung = budgetUi.markLoanPayment(loan.id);
    await auslaufen();
    assert.equal(posts.length, 1, 'Vorbedingung: die Rate ist gebucht');
    assert.deepEqual(gefragt, ['2026-04', '2026-04'], 'das Neuladen holt den Monat, zu dem gerade geblaettert wird');
    await oeffne(0);
    await oeffne(1);
    await Promise.all([schritt, zahlung]);
    assert.deepEqual(stand(), monatsStand('2026-04'), 'der Schritt ist nicht verschluckt');
  });
  // Gegenfall: ohne laufenden Schritt laedt das Schreiben den gezeigten Monat neu.
  await mitMonatsToren('2026-03', async ({ gefragt, oeffne, stand, auslaufen }) => {
    budgetUi.state.loans = { loans: [loan], summary: {} };
    const zahlung = budgetUi.markLoanPayment(loan.id);
    await auslaufen();
    assert.deepEqual(gefragt, ['2026-03']);
    await oeffne(0);
    await zahlung;
    assert.deepEqual(stand(), monatsStand('2026-03'));
  });
});

// Review an #1813 ------------------------------------------------------------

// Der Merker faellt nur mit SEINER Anfrage: landet die ueberholte erste Antwort,
// waehrend die zweite noch laeuft, bleibt deren Ziel der Ausgangspunkt.
test('#1781: die Antwort eines ueberholten Schritts nimmt dem laufenden nicht sein Ziel', async () => {
  await mitMonatsToren('2026-03', async ({ gefragt, oeffne, stand }) => {
    const erster = budgetUi.stepPeriod(1);
    const zweiter = budgetUi.stepPeriod(1);
    await oeffne(0);
    await erster;
    assert.equal(stand().month, '2026-03', 'Vorbedingung: der ueberholte April hat nichts geschrieben');
    const dritter = budgetUi.stepPeriod(1);
    assert.deepEqual(gefragt, ['2026-04', '2026-05', '2026-06'], 'der dritte Schritt zaehlt vom Mai, der noch laedt');
    await oeffne(2);
    await oeffne(1);
    await Promise.all([zweiter, dritter]);
    assert.deepEqual(stand(), monatsStand('2026-06'));
  });
});

test('#1781: der Reiterwechsel nimmt den angefragten Monat mit, nicht den noch gezeigten', async () => {
  // Die Antwort kommt, waehrend die Berichte offen sind.
  await mitMonatsToren('2026-03', async ({ gefragt, oeffne, stand }) => {
    const schritt = budgetUi.stepPeriod(1);
    await budgetUi.changeTab('reports');
    assert.equal(budgetUi.state.reportAnchor, '2026-04-01', 'der Anker der Berichte ist der Monat, zu dem geblaettert wird');
    await oeffne(0);
    await schritt;
    await budgetUi.changeTab('transactions');
    assert.deepEqual(gefragt, ['2026-04'], 'der Rueckweg laedt den alten Monat nicht noch einmal');
    assert.deepEqual(stand(), monatsStand('2026-04'), 'der Schritt ist nicht zurueckgenommen');
  });
  // Hin und zurueck, BEVOR die Antwort da ist: der Monat ist schon angefragt.
  await mitMonatsToren('2026-03', async ({ gefragt, oeffne, stand }) => {
    const schritt = budgetUi.stepPeriod(1);
    await budgetUi.changeTab('reports');
    const zurueck = budgetUi.changeTab('transactions');
    assert.deepEqual(gefragt, ['2026-04'], 'keine zweite Anfrage fuer denselben Monat');
    await oeffne(0);
    await Promise.all([schritt, zurueck]);
    assert.deepEqual(stand(), monatsStand('2026-04'));
  });
  // Gegenfall: wer in den Berichten woandershin blaettert, bekommt beim
  // Rueckweg diesen Monat geladen.
  await mitMonatsToren('2026-03', async ({ gefragt, oeffne, stand }) => {
    await budgetUi.changeTab('reports');
    assert.equal(budgetUi.state.reportAnchor, '2026-03-01');
    budgetUi.state.reportAnchor = '2026-07-01';
    const zurueck = budgetUi.changeTab('transactions');
    assert.deepEqual(gefragt, ['2026-07']);
    await oeffne(0);
    await zurueck;
    assert.deepEqual(stand(), monatsStand('2026-07'));
  });
});

/* Der Wisch (utils/period-swipe.ts) blendet nach onStep das erste Kind des
 * Traegers ein. Hat der Schritt nicht gezeichnet, ist das noch das ALTE Panel.
 * Gemessen an der echten Geste: Finger auf, Finger weiter, Finger ab. */
const periodSwipe = await import('../public/utils/period-swipe.ts');

async function wischVor(onStep) {
  const klassen = [];
  const handlers = {};
  const kind = { style: {}, isConnected: true, classList: { add: (c) => klassen.push(c), remove() {} } };
  const surface = {
    firstElementChild: kind,
    addEventListener: (type, fn) => { handlers[type] = fn; },
    removeEventListener() {},
    closest: () => null,
  };
  const breite = global.window.innerWidth;
  global.window.innerWidth = 375;
  try {
    periodSwipe.wirePeriodSwipe(surface, { enabled: () => true, onStep });
    const target = { closest: () => null };
    handlers.touchstart({ touches: [{ clientX: 250, clientY: 300 }], target });
    handlers.touchmove({ touches: [{ clientX: 100, clientY: 302 }], cancelable: true, preventDefault() {} });
    assert.ok(kind.style.transform, 'Vorbedingung: der Inhalt folgt dem Finger');
    const ende = handlers.touchend({ touches: [] });
    return { ende, klassen, kind };
  } finally {
    global.window.innerWidth = breite;
  }
}

test('#1781: ein Wisch, dessen Schritt nicht gezeichnet hat, laesst nichts hereingleiten', async () => {
  const nicht = await wischVor(async () => false);
  await nicht.ende;
  assert.deepEqual(nicht.klassen, [], 'kein Hereingleiten auf dem alten Panel');
  assert.equal(nicht.kind.style.transform, '', 'aber das Panel steht wieder an seinem Platz');
  // Fuer jeden Aufrufer ohne Rueckgabe (Kalender) bleibt es, wie es war.
  for (const antwort of [undefined, true, null]) {
    const gezeichnet = await wischVor(async () => antwort);
    await gezeichnet.ende;
    assert.deepEqual(gezeichnet.klassen, ['period-swipe-in--next'], `Rueckgabe ${antwort}: es gleitet herein`);
  }
});

test('#1781: der Budget-Schritt meldet dem Wisch, ob er gezeichnet hat', async () => {
  await mitMonatsToren('2026-03', async ({ oeffne, stand }) => {
    // Ein Wisch, den ein Klick auf den Pfeil ueberholt, bevor sein Monat da ist.
    const wisch = await wischVor((step) => budgetUi.stepPeriod(step, { swap: false }));
    const klick = budgetUi.stepPeriod(1);
    await oeffne(0);
    await wisch.ende;
    assert.deepEqual(wisch.klassen, [], 'der ueberholte Wisch blendet das alte Panel nicht ein');
    await oeffne(1);
    await klick;
    assert.deepEqual(stand(), MAI);
  });
  // Gegenfall: der Wisch, den niemand ueberholt, gleitet herein - auch in den Berichten.
  await mitMonatsToren('2026-03', async ({ oeffne, stand }) => {
    const wisch = await wischVor((step) => budgetUi.stepPeriod(step, { swap: false }));
    await oeffne(0);
    await wisch.ende;
    assert.deepEqual(wisch.klassen, ['period-swipe-in--next']);
    assert.deepEqual(stand(), monatsStand('2026-04'));
    budgetUi.state.activeTab = 'reports';
    const berichte = await wischVor((step) => budgetUi.stepPeriod(step, { swap: false }));
    await berichte.ende;
    assert.deepEqual(berichte.klassen, ['period-swipe-in--next']);
  });
});

// ── #1844: die erwartete Abo-Zahlung eines Folgemonats ──────────────────────────
// Der Server rechnet sie beim Lesen (services/subscription-budget-projection.js)
// und schickt sie ohne id. Die Zeile spricht die Sprache der erwarteten Buchung
// (#637) - dieselbe Plakette, derselbe schraffierte Punkt -, hat aber nichts zu
// oeffnen, zu aendern oder zu verbuchen: gebucht wird im Abo.
test('#1844: erwartete Abo-Zeile - erwartet gekennzeichnet, ohne id, ohne Verbuchen, fuehrt zu den Abos', () => {
  const vorher = { ...budgetUi.state };
  const abo = zeile({
    id: null, expected: true, subscription_id: 7, title: 'Streaming <b>', amount: -12.99,
    category: 'subscriptions', date: '2999-02-20', is_pending: 1,
  });
  const erwartet = zeile({ id: 55, title: 'Strom', date: '2999-02-03', is_pending: 1 });
  try {
    Object.assign(budgetUi.state, {
      month: '2999-02', entries: [abo, erwartet], responsibleFilterId: null, groupByResponsible: false,
      ledgerQuery: '', ledgerResults: null, plannedExpandedMonth: null,
    });
    const html = budgetUi.renderEntries();
    const reihen = html.split('<div class="list-row budget-entry').slice(1);
    assert.equal(reihen.length, 2);
    const [aboZeile, serienZeile] = reihen;

    assert.match(aboZeile, /^ budget-entry--pending/, 'dieselbe Optik wie jede erwartete Buchung');
    assert.match(aboZeile, /budget-badge--pending">budget\.pendingBadge</, 'dieselbe Plakette');
    assert.doesNotMatch(aboZeile, /data-id=/, 'keine id: es gibt keine Buchung, die sich oeffnen liesse');
    assert.doesNotMatch(html, /data-id="null"/);
    assert.doesNotMatch(aboZeile, /data-action="confirm"/, 'verbucht wird im Abo, nicht hier');
    assert.match(aboZeile, /data-open-subscription="7"/, 'die Zeile fuehrt zum Abo');
    assert.match(aboZeile, /<button class="list-row__name budget-entry__title" type="button"\s+aria-label="budget\.expectedSubscriptionOpen: Streaming (?:&lt;|<)b(?:&gt;|>), /,
      'der Knopf nennt, wohin er fuehrt, und der Titel ist escaped');
    assert.doesNotMatch(aboZeile, /budget\.editEntry/, 'kein "bearbeiten" fuer etwas, das sich nicht bearbeiten laesst');

    // Gegenstueck: die erwartete Buchung einer Serie behaelt id und Verbuchen.
    assert.match(serienZeile, /data-id="55"/);
    assert.match(serienZeile, /data-action="confirm" data-id="55"/);
    assert.doesNotMatch(serienZeile, /data-open-subscription/);
  } finally { Object.assign(budgetUi.state, vorher); }
});

/* Critique 2026-10-16 (Block G6): die Kurzzeile der Uebersicht ist mobil EINE
 * Zeile, bis man sie aufklappt (erste Buchung y=384 -> 285 bei 390x844); der
 * Startsaldo eines Kontos bricht nicht mehr von seinem Betrag; eine Kategorie
 * traegt in Uebersicht, Plan und Statistik DIESELBE Farbe (D9), der Zustand
 * des Plans spricht ueber Text und Icon. */
// ── Buchungsdialog: alle Fehler auf einmal (Critique R19, 2026-10-16) ───────
//
// Die Pruefung brach beim ersten Fehler ab, Titel vor Betrag, obwohl der
// Betrag oben steht. entryFormErrors liefert jetzt ALLE Fehler; die Reihenfolge
// im Bild stellt reportFieldErrors her (test:modal-utils).
test('entryFormErrors: ein leerer Dialog meldet Betrag, Kategorie und Datum zugleich (Titel ist optional, #2403)', () => {
  const fields = Object.fromEntries(['bm-title', 'bm-amount', 'bm-category', 'bm-subcategory', 'bm-date']
    .map((id) => [`#${id}`, { id, value: '' }]));
  const panel = { querySelector: (sel) => fields[sel] ?? null };
  const ids = (list) => list.filter(Boolean).map(([el, msg]) => [el.id, msg]);
  assert.deepEqual(ids(budgetUi.entryFormErrors(panel, { title: '', category: '', subcategory: '', date: '' })), [
    ['bm-amount', 'common.amountNotPositive'],
    ['bm-category', 'budget.categoryRequired'],
    ['bm-date', 'calendar.invalidDate'],
  ]);
  // Ein Betrag neben dem Raster der Waehrung ist ein Fehler am Betrag - neben
  // dem fehlenden Titel, nicht erst nach ihm. Gelesen wird der TEXT (D1).
  const before = budgetUi.state.currency;
  budgetUi.state.currency = 'EUR';
  const valid = { category: 'Lebensmittel', subcategory: '', date: '2026-10-16' };
  try {
    fields['#bm-amount'].value = '1,005';
    assert.deepEqual(ids(budgetUi.entryFormErrors(panel, { title: '', ...valid })).map(([id]) => id), ['bm-amount']);
    // Critique R23 P1: "1.200" ist unter de gruppiert - benannt abgewiesen,
    // nie still 1,20 gespeichert.
    fields['#bm-amount'].value = '1.200';
    const [[, grouped]] = ids(budgetUi.entryFormErrors(panel, { title: 'Brot', ...valid }));
    assert.match(grouped, /^common\.amountGrouped/);
    fields['#bm-amount'].value = '3,50';
    assert.deepEqual(ids(budgetUi.entryFormErrors(panel, { title: 'Brot', ...valid })), []);
  } finally {
    budgetUi.state.currency = before;
  }
});

// ── Statistik: Trend auf die Waehrung gerundet, Ziel als Text (Critique R19) ─
async function renderCatBarsWith({ byCategory, prevByCategory, plans = {} }) {
  const { __test: st } = await import('../public/pages/budget/stats.ts');
  const view = st.statsView();
  const saved = { root: view.root, data: view.data, prev: view.prev, ctx: view.ctx };
  let html = '';
  const host = { ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { html = nodesMarkup(n); }, insertAdjacentHTML(_where, markup) { html += markup; } };
  Object.assign(view, {
    root: { querySelector: (sel) => (sel === '#budget-stats-cat' ? host : null) },
    data: { range: 'month', plans, byCategory },
    prev: prevByCategory ? { byCategory: prevByCategory } : null,
    ctx: {
      esc: (s) => String(s), currency: 'EUR',
      formatAmount: (n) => `${n} €`, categoryLabel: (c) => c,
    },
  });
  try {
    st.renderCatBars();
    return html;
  } finally {
    Object.assign(view, saved);
  }
}

test('Statistik: eine Differenz, die nur ein Rundungsrest ist, zeigt keinen Pfeil (Critique R19)', async () => {
  // 300,30 - 300,20 - 0,10 ist im Float 2,8e-14, nicht 0.
  const html = await renderCatBarsWith({
    byCategory: [{ category: 'food', expenses: -(300.30 - 300.20 - 0.10 + 50) }],
    prevByCategory: [{ category: 'food', expenses: -50 }],
  });
  assert.match(html, /metric-card__trend--neutral/, 'die Null-Differenz traegt eine Valenz');
  assert.match(html, /data-lucide="minus"/);
  assert.doesNotMatch(html, /trending-up|trending-down/);
});

test('R24 G4-Budget-P3-5: unter "Ausgaben" und "Einnahmen" stehen Betraege ohne Vorzeichen, nur die Veraenderung traegt eins', async () => {
  const html = await renderCatBarsWith({
    byCategory: [{ category: 'food', expenses: -1200, income: 0 }, { category: 'salary', expenses: 0, income: 3000 }],
    prevByCategory: [{ category: 'food', expenses: -1000, income: 0 }],
  });
  assert.match(html, /budget-bar-row__amount">1200 €/, 'die Ausgabe ohne Minus, wie in der Uebersicht');
  assert.match(html, /budget-chart-block__total">1200 €</, 'die Summe des Blocks ebenso');
  assert.match(html, /budget-bar-row__amount">3000 €/, 'die Einnahme ohne Plus');
  assert.doesNotMatch(html, /budget-(?:bar-row__amount|chart-block__total)">[-+\u2212]/, 'kein Vorzeichen an Betrag oder Summe');
});

test('Statistik: das Ziel steht als Text, und seine Marke klemmt nicht an der Kante (Critique R19)', async () => {
  const html = await renderCatBarsWith({
    byCategory: [{ category: 'food', expenses: -1200 }, { category: 'rent', expenses: -600 }],
    plans: { food: 1700 },
  });
  // Skala ueber max(Betrag, Ziel): das Ziel 1700 ist der Rand, 1200 bleibt darunter.
  assert.match(html, /<div (?=[^>]*class="budget-bar-row__target")(?=[^>]*style="--target-pos:1\.0000")(?=[^>]*aria-hidden="true")/);
  assert.match(html, /--bar-scale:0\.7059/, 'der Betrag skaliert gegen das Ziel, nicht gegen sich selbst');
  assert.match(html, /<span aria-hidden="true">budget\.planTargetOf\{"amount":"1700 €"\}<\/span>/);
  assert.match(html, /class="sr-only">budget\.planTargetSr\{"amount":"1700 €","percent":"[^"]+"\}/);
  assert.doesNotMatch(html, /title="budget\.planTarget/, 'das Ziel ist wieder nur per title erklaert');
});

// -------------------------------------------------------------------------
// #1997: eine spaete Erfolgsantwort schliesst nur ihren EIGENEN Dialog
// -------------------------------------------------------------------------

// Kommt die Antwort erst, nachdem der Nutzer den Dialog geschlossen und einen
// anderen geoeffnet hat, darf das force-Schliessen nur den eigenen treffen. Ob
// der Slot noch denselben Dialog haelt, entscheidet closeModal({ context }) in
// components/modal.js (am echten Modul gemessen in test-modal-dead-time.js);
// hier zaehlt die Verdrahtung: jeder Weg der Seite, der nach einer Anfrage
// schliesst, reicht den VOR der Anfrage gemerkten Kontext hinein. Gefahren wird
// je Weg der echte Handler an einem Attrappen-Panel; die schreibende Anfrage
// wechselt den Kontext, wie es ein inzwischen geoeffneter Dialog tut.

/**
 * Ein Attrappen-Panel: jedes Element entsteht beim ersten Griff, `werte` belegt
 * es vor. Die Typ-Leiste fehlt: die geteilten Bausteine (wireTablist,
 * attachSegmentIndicator) sind bei fehlender Leiste ein No-op.
 */
function attrappenPanel(werte = {}) {
  const handlers = {};
  const els = {};
  const fehlt = new Set(['.budget-type-toggle']);
  const el = (sel) => {
    if (fehlt.has(sel)) return null;
    if (!els[sel]) {
      els[sel] = Object.assign({
        value: '', checked: false, hidden: false, disabled: false, textContent: '', dataset: {}, style: {},
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        setAttribute() {}, removeAttribute() {}, getAttribute: () => null, hasAttribute: () => false,
        addEventListener(type, fn) { handlers[`${sel}:${type}`] = fn; },
        removeEventListener() {},
        querySelector: (inner) => el(`${sel} ${inner}`), querySelectorAll: () => [],
        replaceChildren() {}, append() {}, prepend() {}, appendChild() {}, insertAdjacentHTML() {}, focus() {},
        ownerDocument: litDocument,
        closest: () => null, contains: () => false, getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
      }, werte[sel] ?? {});
    }
    return els[sel];
  };
  const panel = { querySelector: el, querySelectorAll: () => [], addEventListener() {}, contains: () => false };
  const ausloesen = (sel, type = 'click') => handlers[`${sel}:${type}`]({ preventDefault() {}, currentTarget: el(sel), target: el(sel) });
  return { panel, ausloesen };
}

/** Oeffnet einen Dialog ueber den Modal-Stub und verdrahtet ihn am Attrappen-Panel. */
async function budgetDialog(oeffne, werte) {
  let opts = null;
  globalThis.__openModal = (o) => { opts = o; };
  try { await oeffne(); } finally { delete globalThis.__openModal; }
  assert.ok(opts, 'der Dialog wurde geoeffnet');
  const { panel, ausloesen } = attrappenPanel(werte);
  opts.onSave(panel);
  return ausloesen;
}

const BUDGET_KONTO = () => ({ id: 3, name: 'Giro', type: 'checking', starting_balance: 0, current_balance: 0, archived: 0, color: null });
const BUDGET_BUCHUNG = (extra = {}) => ({
  id: 21, title: 'Miete', amount: -800, category: 'misc', subcategory: '', date: '2026-06-03',
  is_recurring: 0, recurrence_parent_id: null, ...extra,
});
const BUDGET_BUCHUNG_WERTE = {
  '#bm-title': { value: 'Miete' }, '#bm-amount': { value: '800' }, '#bm-category': { value: 'misc' },
  '#bm-date': { value: '2026-06-03' }, '#bm-interval': { value: 'monthly' }, '#bm-interval-count': { value: '1' },
};
const BUDGET_DARLEHEN_WERTE = {
  '#lm-borrower': { value: 'Mia' }, '#lm-start': { value: '2026-06' }, '#lm-interest-mode': { value: 'none' },
  '#lm-amount': { value: '1200' }, '#lm-installments': { value: '12' },
};

/** [Name, Vorbereitung (liefert den Ausloeser)]: jeder Weg, der nach seiner Anfrage schliesst. */
const BUDGET_ERFOLGSWEGE = [
  ['Konto archivieren', async () => {
    const klick = await budgetDialog(() => budgetUi.openAccountModal(BUDGET_KONTO()));
    return () => klick('#am-archive');
  }],
  ['Konto speichern', async () => {
    const klick = await budgetDialog(() => budgetUi.openAccountModal(BUDGET_KONTO()), {
      '#am-name': { value: 'Giro' }, '#am-type': { value: 'checking' }, '#am-balance': { value: '0' },
    });
    return () => klick('#am-save');
  }],
  ['Buchung anlegen', async () => {
    const klick = await budgetDialog(() => budgetUi.openBudgetModal({ mode: 'create' }), BUDGET_BUCHUNG_WERTE);
    return () => klick('#bm-save');
  }],
  ['Buchung einer Serie bearbeiten (vor der Umfangsfrage)', async () => {
    const entry = BUDGET_BUCHUNG({ is_recurring: 1 });
    const klick = await budgetDialog(() => budgetUi.openBudgetModal({ mode: 'edit', entry }),
      { ...BUDGET_BUCHUNG_WERTE, '#bm-recurring': { checked: true } });
    return () => klick('#bm-save');
  }],
  ['Buchung bearbeiten', async () => {
    const entry = BUDGET_BUCHUNG();
    const klick = await budgetDialog(() => budgetUi.openBudgetModal({ mode: 'edit', entry }), BUDGET_BUCHUNG_WERTE);
    return () => klick('#bm-save');
  }],
  ['Darlehen aus dem Buchungsdialog anlegen', async () => {
    const klick = await budgetDialog(() => budgetUi.openBudgetModal({ mode: 'create', initialType: 'loan' }), BUDGET_DARLEHEN_WERTE);
    return () => klick('#bm-save');
  }],
  ['Darlehen im eigenen Dialog speichern', async () => {
    const klick = await budgetDialog(() => budgetUi.openLoanModal(), BUDGET_DARLEHEN_WERTE);
    return () => klick('#lm-save');
  }],
  ['Vorgemerkte Buchung bestaetigen', async () => {
    budgetUi.state.entries = [BUDGET_BUCHUNG({ id: 22 })];
    const klick = await budgetDialog(() => budgetUi.openConfirmBookingModal(22), {
      '#cb-amount': { value: '800' }, '#cb-date': { value: '2026-06-03' },
    });
    return () => klick('#cb-save');
  }],
  // Stufe C (PR 2b): die Umbuchung und der Plan schliessen ebenso nur ihren eigenen Dialog.
  ['Umbuchung anlegen', async () => {
    const { openTransferDialog } = await import('../public/pages/budget/dialogs/transfer.ts');
    const konten = [{ ...BUDGET_KONTO(), id: 3 }, { ...BUDGET_KONTO(), id: 4, name: 'Tagesgeld' }];
    const klick = await budgetDialog(() => openTransferDialog(/** @type {any} */ ({
      accounts: konten, categories: [{ key: 'misc', name: 'Sonstiges' }], subcategories: {}, month: '2026-06',
      currency: 'EUR', budgetMode: 'shared', readOnly: () => false, onSaved: async () => {}, onDelete: async () => {},
      onError: (/** @type {any} */ err) => { throw err; },
    })), {
      '#bt-title': { value: 'Sparen' }, '#bt-amount': { value: '50' }, '#bt-category': { value: 'misc' },
      '#bt-subcategory': { value: '' }, '#bt-date': { value: '2026-06-03' }, '#bt-from': { value: '3' }, '#bt-to': { value: '4' },
      '#bt-recurring': { checked: false }, '#bt-confirm': { checked: false },
      '#bt-interval': { value: 'monthly' }, '#bt-interval-count': { value: '1' },
    });
    return () => klick('#bt-save');
  }],
  ['Plan speichern', async () => {
    const { __test: plaene } = await import('../public/pages/budget/plans.ts');
    plaene.view.ctx = { currency: 'EUR', month: '2026-06', categoryLabel: (/** @type {string} */ c) => c, formatAmount: String };
    plaene.view.data = { plans: [] };
    const klick = await budgetDialog(() => plaene.openPlanEditor({ category: 'misc' }), { '#plan-amount': { value: '100', select() {}, focus() {} } });
    return () => klick('#plan-save');
  }],
];

test('Erfolg nach Dialogwechsel - jeder Weg schliesst nur mit dem Kontext von VOR der Anfrage (#1997)', async () => {
  const s = budgetUi.state;
  const zuvor = { ...s };
  const vorherToast = globalThis.window.yuvomi.showToast;
  const toasts = [];
  globalThis.window.yuvomi.showToast = (text, kind) => { toasts.push([text, kind]); };
  budgetUi.updateTabsForTest({ classList: { toggle() {} }, querySelector: () => null });
  try {
    for (const [name, vorbereiten] of BUDGET_ERFOLGSWEGE) {
      Object.assign(s, {
        month: '2026-06', activeTab: 'budget', budgetMode: 'shared', currency: 'EUR', entries: [], accounts: [],
        members: [], loans: [],
        meta: { expenseCategories: [{ key: 'misc', name: 'Sonstiges' }], incomeCategories: [], subcategories: {} },
      });
      const ausloesen = await vorbereiten();
      toasts.length = 0;
      let kontext = 'eigener-dialog';
      const geschlossen = [];
      const geschrieben = [];
      globalThis.__modalContextId = () => kontext;
      globalThis.__closeModal = (opts) => { geschlossen.push(opts); };
      // Die Umfangsfrage einer Serie bricht ab; der Weg zaehlt bis zu ihr.
      globalThis.__openModal = (o) => { o.onClose?.(); };
      const schreibe = (verb) => async (path) => {
        geschrieben.push(`${verb} ${path}`);
        kontext = 'ein-anderer-dialog';
        return { data: { id: 99 } };
      };
      globalThis.__apiStub = {
        get: async () => ({ data: [] }),
        post: schreibe('POST'), put: schreibe('PUT'), patch: schreibe('PATCH'), delete: schreibe('DELETE'),
      };
      try {
        await ausloesen();
        // Die Serie schliesst VOR der Umfangsfrage, also vor ihrer Anfrage;
        // jeder andere Weg schreibt erst und schliesst dann.
        if (!name.includes('Umfangsfrage')) assert.ok(geschrieben.length > 0, `${name}: der Weg schreibt`);
        assert.equal(toasts.some(([, art]) => art === 'danger'), false,
          `${name}: der Erfolg ist kein Fehler (${JSON.stringify(toasts)})`);
        assert.ok(geschlossen.length >= 1, `${name}: der Weg schliesst (${JSON.stringify(geschlossen)}, ${JSON.stringify(geschrieben)})`);
        assert.equal(geschlossen[0].force, true, `${name}: force wie bisher`);
        assert.equal(geschlossen[0].context, 'eigener-dialog',
          `${name}: geschlossen wird ohne den Kontext von vor der Anfrage - die spaete Antwort traefe den Dialog, der jetzt offen ist`);
      } finally {
        delete globalThis.__modalContextId;
        delete globalThis.__closeModal;
        delete globalThis.__openModal;
        delete globalThis.__apiStub;
      }
    }
  } finally {
    globalThis.window.yuvomi.showToast = vorherToast;
    Object.assign(s, zuvor);
  }
});

test('der Schalter reist je nach „Wiederkehrend" als is_pending oder recurrence_confirm, der Hinweis folgt (#2534)', async () => {
  const s = budgetUi.state;
  const g = /** @type {any} */ (globalThis);
  const zuvor = { ...s };
  Object.assign(s, {
    month: '2026-06', activeTab: 'budget', budgetMode: 'shared', currency: 'EUR', entries: [], accounts: [], members: [], loans: [],
    meta: { expenseCategories: [{ key: 'misc', name: 'Sonstiges' }], incomeCategories: [], subcategories: {} },
  });
  const vorherToast = g.window.yuvomi.showToast;
  g.window.yuvomi.showToast = () => {};
  budgetUi.updateTabsForTest({ classList: { toggle() {} }, querySelector: () => null });
  /** @type {Array<[string, any]>} */
  const gesendet = [];
  g.__apiStub = {
    get: async () => ({ data: [] }),
    post: async (/** @type {string} */ path, /** @type {any} */ body) => { gesendet.push([path, body]); return { data: { id: 99 } }; },
    put: async () => ({ data: {} }), patch: async () => ({ data: {} }), delete: async () => ({ data: {} }),
  };
  g.__closeModal = () => {};
  g.__modalContextId = () => 'x';
  try {
    /** @type {Array<[boolean, { is_pending: number, recurrence_confirm: number }]>} */
    const faelle = [[false, { is_pending: 1, recurrence_confirm: 0 }], [true, { is_pending: 0, recurrence_confirm: 1 }]];
    for (const [wiederkehrend, erwartet] of faelle) {
      gesendet.length = 0;
      /** @type {any} */
      let opts = null;
      g.__openModal = (/** @type {any} */ o) => { opts = o; };
      budgetUi.openBudgetModal({ mode: 'create' });
      delete g.__openModal;
      const { panel, ausloesen } = attrappenPanel({ ...BUDGET_BUCHUNG_WERTE, '#bm-recurring': { checked: wiederkehrend }, '#bm-confirm-first': { checked: true } });
      opts.onSave(panel);
      ausloesen('#bm-recurring', 'change');
      const hinweis = panel.querySelector('#bm-confirm-first-hint').textContent;
      assert.equal(/Single|Diese Buchung/.test(hinweis), !wiederkehrend, `Hinweis passt zu wiederkehrend=${wiederkehrend}: ${hinweis}`);
      await ausloesen('#bm-save');
      /** @type {any} */
      const body = gesendet.find(([path]) => path === '/budget')?.[1];
      assert.ok(body, `POST /budget ging raus (${JSON.stringify(gesendet.map(([p]) => p))})`);
      assert.equal(body.is_pending, erwartet.is_pending, `is_pending bei wiederkehrend=${wiederkehrend}`);
      assert.equal(body.recurrence_confirm, erwartet.recurrence_confirm, `recurrence_confirm bei wiederkehrend=${wiederkehrend}`);
    }
  } finally {
    delete g.__apiStub; delete g.__closeModal; delete g.__modalContextId; delete g.__openModal;
    g.window.yuvomi.showToast = vorherToast;
    Object.assign(s, zuvor);
  }
});

/* DAS ENDE EINER SERIE BUCHTE IHRE ERSTE ZAHLUNG AUS (Codex-Befund an #2986).
 * Eine Serie mit "Erst nach Bestaetigung buchen" oeffnet mit angehaktem
 * Schalter, er traegt dort recurrence_confirm. Wer "Wiederkehrend" abwaehlt,
 * um die Serie zu beenden, schickte denselben Haken als is_pending: 1, und der
 * PUT speichert ihn. Die schon gebuchte erste Zahlung fiel still aus Summen und
 * Kontostaenden. Beim Wechsel zeigt der Schalter den gespeicherten Stand des
 * neuen Modus, nicht den des alten. */
test('wer eine bestaetigungspflichtige Serie beendet, laesst die erste Buchung gebucht (#2534)', async () => {
  const s = budgetUi.state;
  const g = /** @type {any} */ (globalThis);
  const zuvor = { ...s };
  Object.assign(s, {
    month: '2026-06', activeTab: 'budget', budgetMode: 'shared', currency: 'EUR', entries: [], accounts: [], members: [], loans: [],
    meta: { expenseCategories: [{ key: 'misc', name: 'Sonstiges' }], incomeCategories: [], subcategories: {} },
  });
  const vorherToast = g.window.yuvomi.showToast;
  g.window.yuvomi.showToast = () => {};
  budgetUi.updateTabsForTest({ classList: { toggle() {} }, querySelector: () => null });
  /** @type {Array<[string, any]>} */
  const gesendet = [];
  g.__apiStub = {
    get: async () => ({ data: [] }),
    post: async () => ({ data: {} }),
    put: async (/** @type {string} */ path, /** @type {any} */ body) => { gesendet.push([path, body]); return { data: { id: 31 } }; },
    patch: async () => ({ data: {} }), delete: async () => ({ data: {} }),
  };
  g.__closeModal = () => {};
  g.__modalContextId = () => 'x';
  try {
    /** @type {any} */
    const entry = BUDGET_BUCHUNG({ id: 31, is_recurring: 1, recurrence_confirm: 1, is_pending: 0 });
    /** @type {any} */
    let opts = null;
    g.__openModal = (/** @type {any} */ o) => { opts = o; };
    budgetUi.openBudgetModal({ mode: 'edit', entry });
    delete g.__openModal;
    // Der Schalter steht, wie die Serie ihn oeffnet, auf an; abgewaehlt wird nur "Wiederkehrend".
    const { panel, ausloesen } = attrappenPanel({ ...BUDGET_BUCHUNG_WERTE, '#bm-recurring': { checked: false }, '#bm-confirm-first': { checked: true } });
    opts.onSave(panel);
    ausloesen('#bm-recurring', 'change');
    assert.equal(panel.querySelector('#bm-confirm-first').checked, false, 'der Schalter zeigt den Stand der gebuchten ersten Zahlung');
    await ausloesen('#bm-save');
    /** @type {any} */
    const body = gesendet.find(([path]) => path === '/budget/31')?.[1];
    assert.ok(body, `PUT /budget/31 ging raus (${JSON.stringify(gesendet.map(([p]) => p))})`);
    assert.equal(body.is_recurring, 0, 'die Serie endet');
    assert.equal(body.is_pending, 0, 'die erste Zahlung bleibt gebucht');
    // Zurueck auf "Wiederkehrend": die Serie traegt ihre Bestaetigungspflicht wieder.
    /** @type {any} */ (panel.querySelector('#bm-recurring')).checked = true;
    ausloesen('#bm-recurring', 'change');
    assert.equal(panel.querySelector('#bm-confirm-first').checked, true, 'die Serie zeigt wieder ihre Bestaetigungspflicht');
  } finally {
    delete g.__apiStub; delete g.__closeModal; delete g.__modalContextId; delete g.__openModal;
    g.window.yuvomi.showToast = vorherToast;
    Object.assign(s, zuvor);
  }
});

// --------------------------------------------------------
// D8 (Critique R21): Rot nur fuer echte Ueberziehung oder Fehler
// --------------------------------------------------------

/* SIEBENMAL ROT IN DER STATISTIK. Jede Kategorie, die mehr kostete als im
 * Vormonat, trug ihr Delta in --color-danger - "+25,00 €" bei 25 von 80 €
 * Plan. Eine Veraenderung ist keine Warnung: Deltas und Richtungen stehen in
 * der Sekundaerfarbe mit Vorzeichen und Pfeil (trendMarkup ohne Valenz). Rot
 * traegt erst ein ueberschrittener Plan, und der steht dann am "von 80 €". */
/* DIE KREDITKARTE STAND DAUERHAFT ROT. Ihr Saldo ist ihrer Natur nach ein
 * Minus (-560,98 €) - das ist kein Konto im Minus, sondern die offene
 * Rechnung. Rot traegt sie erst, wenn der gepflegte Rahmen ueberschritten
 * ist; jedes andere Konto im Minus bleibt rot (D8). */
test('D8: eine Kreditkarte im Minus ist nicht rot, erst ueber dem Rahmen', () => {
  const zuvor = { accounts: budgetUi.state.accounts, netWorth: budgetUi.state.netWorth };
  try {
    budgetUi.state.netWorth = 100;
    const row = (account) => {
      budgetUi.state.accounts = [{ id: 1, name: 'Konto', starting_balance: 0, archived: 0, ...account }];
      const html = budgetUi.renderAccountsPage();
      return /budget-account__balance (budget-account__balance--[a-z]+)/.exec(html)?.[1];
    };
    assert.equal(row({ type: 'credit', current_balance: -560.98 }), 'budget-account__balance--neutral', 'die offene Kartenrechnung ist kein Alarm');
    assert.equal(row({ type: 'credit', current_balance: -560.98, available_limit: 439.02 }), 'budget-account__balance--neutral');
    assert.equal(row({ type: 'credit', current_balance: -1200, available_limit: -200 }), 'budget-account__balance--negative', 'ueber dem Rahmen ist sie rot');
    assert.equal(row({ type: 'checking', current_balance: -1.6 }), 'budget-account__balance--negative', 'ein Girokonto im Minus bleibt rot');
    assert.equal(row({ type: 'savings', current_balance: 5 }), 'budget-account__balance--positive');
  } finally {
    budgetUi.state.accounts = zuvor.accounts;
    budgetUi.state.netWorth = zuvor.netWorth;
  }
});

// --------------------------------------------------------
// Pfeiltasten am Zeitraum-Stepper (Critique R21, Persona Alex): wer auf einem
// Pfeil, dem Wert oder "Aktuell" steht, blaettert mit Links/Rechts - die
// Taste, die auf den Knopf zeigt (RTL gespiegelt). Ausgeloest wird der Knopf.
// --------------------------------------------------------
test('Zeitraum-Stepper: Links/Rechts loesen den Pfeil aus, RTL gespiegelt, mit Modifikator nichts', async () => {
  const { wirePeriodArrowKeys, periodArrowKeys } = await import('../public/utils/period-stepper.ts');
  assert.deepEqual(periodArrowKeys(false), { prev: 'ArrowLeft', next: 'ArrowRight' });
  assert.deepEqual(periodArrowKeys(true), { prev: 'ArrowRight', next: 'ArrowLeft' });
  const clicks = [];
  const button = (cls) => ({ cls, disabled: false, hidden: false, inert: false, click: () => clicks.push(cls) });
  const prev = button('prev');
  const next = button('next');
  let direction = 'ltr';
  const group = { dataset: {}, querySelector: (sel) => (sel === '.period-stepper__prev' ? prev : sel === '.period-stepper__next' ? next : null) };
  const value = { closest: () => ({ parentElement: group }) };
  let handler = null;
  group.addEventListener = (type, fn) => { if (type === 'keydown') handler = fn; };
  const realStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ direction });
  try {
    wirePeriodArrowKeys(group);
    wirePeriodArrowKeys(group); // ein Traeger, ein Lauscher
    assert.equal(typeof handler, 'function');
    const press = (key, extra = {}) => {
      let prevented = false;
      handler({ key, target: value, preventDefault: () => { prevented = true; }, ...extra });
      return prevented;
    };
    assert.equal(press('ArrowRight'), true);
    assert.equal(press('ArrowLeft'), true);
    assert.deepEqual(clicks, ['next', 'prev']);
    direction = 'rtl';
    press('ArrowRight');
    assert.deepEqual(clicks.at(-1), 'prev', 'in RTL zeigt Rechts auf "zurueck"');
    assert.equal(press('ArrowRight', { altKey: true }), false, 'mit Modifikator gehoert die Taste dem Browser');
    assert.equal(press('ArrowUp'), false);
    next.disabled = true;
    direction = 'ltr';
    assert.equal(press('ArrowRight'), false, 'ein gesperrter Pfeil (Laden) bleibt gesperrt');
  } finally {
    globalThis.getComputedStyle = realStyle;
  }
  // Dass das Budget ihn an seinen Stepper haengt, misst test:budget-page an der echten Seite.
});

// Critique R22 (D10, a4 P2): der Tipp auf eine Buchung oeffnete das Bearbeiten
// mit dem Fokus im Betrag - am Telefon fuhr die Tastatur hoch, obwohl man die
// Buchung meist nur ansehen wollte. Ohne schwebenden Zeiger kommt das Blatt ohne
// Feldfokus (der Titel traegt ihn); am Zeiger und beim Anlegen bleibt der Betrag.
// Seit R23 (D13) ist das die geteilte Regel `initialFocus: 'edit'` des Dialogs
// (modal.js resolveInitialFocus, Verhalten in test:modal-utils), kein Eigenbau.
test('R22 D10: Bearbeiten einer Buchung nimmt die Bearbeiten-Regel, Anlegen beginnt im Betrag', () => {
  const entry = { id: 4, title: 'REWE', amount: -40, category: 'food', subcategory: 'groceries', date: '2026-06-03' };
  assert.equal(buchungsDialog({ mode: 'edit', entry }).initialFocus, 'edit', 'am Finger holt der Tipp auf die Zeile keine Tastatur');
  assert.equal(buchungsDialog({ mode: 'create' }).initialFocus, 'first-field', 'Anlegen beginnt im Betrag');
});

// R23 (D8, Rest aus S1): die Umbuchung meldet ALLE Fehler auf einmal, wie der
// Buchungsdialog - vorher einen je Klick, und wer drei Felder vergass, klickte dreimal.
test('Umbuchung: ein leerer Dialog meldet Kategorie, Betrag und Konten zugleich (reportFieldErrors); der Titel darf leer bleiben (R24)', async () => {
  const { wireTransferForm } = await import('../public/pages/budget/dialogs/transfer.ts');
  const element = (value = '') => ({ value, checked: false, dataset: {}, addEventListener() {}, setAttribute() {}, removeAttribute() {} });
  const select = Object.assign(element(), { ownerDocument: litDocument });
  select.replaceChildren = () => {};
  const elements = {
    '#bt-category': element(''), '#bt-subcategory': select, '#bt-subcategory-group': {},
    '#bt-title': element('  '), '#bt-amount': element(''), '#bt-date': element('2026-10-24'),
    '#bt-from': element('0'), '#bt-to': element('0'),
    '#bt-recurring': element(), '#bt-confirm': element(), '#bt-save': element(),
    '#bt-interval': element('monthly'), '#bt-interval-count': element('1'), '#bt-interval-unit': {},
  };
  const name = (el) => Object.keys(elements).find((k) => elements[k] === el);
  const reported = [];
  const previous = globalThis.__reportFieldError;
  globalThis.__reportFieldError = (el) => { reported.push(name(el)); };
  try {
    const save = wireTransferForm({ querySelector: (selector) => elements[selector] ?? null }, {
      accounts: [], currency: 'EUR', subcategories: {}, readOnly: () => false, onSaved() {}, onError() {}, onDelete: async () => {},
    });
    await save(elements['#bt-save']);
    assert.deepEqual(reported, ['#bt-category', '#bt-amount', '#bt-to']);
  } finally {
    if (previous === undefined) delete globalThis.__reportFieldError; else globalThis.__reportFieldError = previous;
  }
});

// R23 S11 (Rest aus S1): die Belohnungen fuehrten einen eigenen Satzbaustein
// fuer Geldfehler (moneyAmountProblemText), weil ihr kleinster Schritt den
// Stellen des SERVERS folgt. Jetzt nimmt der EINE Baustein diese Stellen an.
test('R23: ein Satzbaustein fuer Geldfehler, auch mit den Stellen des Servers', async () => {
  const { amountProblemText } = await import('/utils/amount-field.ts');
  const precision = (digits) => amountProblemText('precision', 'EUR', { digits });
  assert.notEqual(precision(3), precision(2), 'die Stellen des Servers bestimmen den Schritt');
  assert.equal(amountProblemText('precision', 'EUR'), amountProblemText('precision', 'EUR', {}), 'ohne Stellen die der Waehrung');
  // Dass die Belohnungen ihn mit den Stellen des Servers rufen: test:rewards-page.
});

// R23 S11 (Rest aus S7, D11): "Faellig in 140 Tagen" verlangte Kopfrechnen.
// Bis 30 Tage genau, darueber die grobe Stufe wie jeder Abstand der App.
test('R23: die Abo-Faelligkeit nennt ueber einen Monat Wochen, Monate oder Jahre', async () => {
  const { __test: abos } = /** @type {any} */ (await import('../public/pages/subscriptions/index.ts'));
  const { todayKey } = await import('/shared/date.ts');
  const { addLocalDays } = await import('/shared/date.ts');
  const { daysFromTodayText } = await import('/utils/date-format.ts');
  const due = (/** @type {any} */ days) => abos.dueLabel({ next_payment_date: addLocalDays(todayKey(), days) });
  assert.match(due(6), /subscriptions\.dueInDays/, 'bis 30 Tage genau');
  assert.match(due(30), /subscriptions\.dueInDays/);
  assert.equal(due(140), daysFromTodayText(140), '140 Tage: Monate');
  assert.doesNotMatch(due(140), /subscriptions\.dueInDays/);
  assert.equal(due(400), daysFromTodayText(400), 'mehr als ein Jahr: Jahre');
  assert.match(due(0), /subscriptions\.dueToday/);
  assert.match(due(-3), /subscriptions\.overdueDays/);
});

// R24 (Critique G4-Budget-P3-4): die Plan-Pille nannte das Modul („+ Budget"
// im Modul Budget), nicht das Objekt. Jetzt „+ Kategoriebudget", und die
// Ansage sagt dasselbe Nomen - in jeder Sprache ist die Pille nicht der
// Modulname.
test('R24: die Plan-Pille nennt das Kategoriebudget, nicht das Modul', async () => {
  const { readdirSync } = await import('node:fs');
  const { readFileSync } = await import('./read-source.js');
  const dir = new URL('../public/locales/', import.meta.url);
  const de = JSON.parse(readFileSync(new URL('de.json', dir), 'utf8'));
  assert.equal(de.newLabel.budgetPlan, 'Kategoriebudget');
  assert.equal(de.budget.planAddBudget, 'Kategoriebudget festlegen');
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const loc = JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
    assert.notEqual(loc.newLabel.budgetPlan.toLowerCase(), loc.budget.title.toLowerCase(), `${file}: die Pille wiederholt den Modulnamen`);
  }
});

// Critique R24 G4-Budget-P2-1: die Umbuchung im Geldgeruest.
test('R24: die Umbuchung - Betrag mit Waehrungszeichen, Von -> Auf in einer Zeile, Seltenes hinter "Weitere Angaben", Titel darf leer bleiben', async () => {
  const { transferFields, wireTransferForm } = await import('../public/pages/budget/dialogs/transfer.ts');
  const accounts = [{ id: 1, name: 'Giro', currency: 'EUR' }, { id: 2, name: 'Spar', currency: 'EUR' }];
  const html = markupOf(transferFields({ accounts, categories: [{ key: 'financial_other', name: 'F' }], month: '2026-10', currency: 'EUR', budgetMode: 'shared' }));
  assert.match(html, /<div class="budget-amount-field">\s*<input class="form-input budget-amount-input" id="bt-amount"/, 'derselbe Betragsbaustein wie die Buchung');
  assert.match(html, /<span class="budget-amount-field__unit" id="bt-amount-unit">/, 'mit dem Zeichen der Waehrung im Feld');
  assert.match(html, /<div class="budget-transfer-route">[\s\S]*id="bt-from"[\s\S]*budget-transfer-route__arrow[\s\S]*id="bt-to"/, 'Von -> Auf in einer Zeile');
  assert.doesNotMatch(html, /for="bt-title">budget\.titleLabel<span class="required-marker"/, 'der Titel traegt keinen Stern mehr');
  // Seit Budget PR 2c die lit-Faltung advancedSectionMarkup (utils/fold-markup.ts): genau eine.
  const folds = [...html.matchAll(/<details\b[^>]*class="form-advanced"[^>]*>/g)];
  assert.equal(folds.length, 1);
  assert.doesNotMatch(folds[0][0], /\bopen\b/, 'eine neue Umbuchung klappt "Weitere Angaben" nicht auf');
  const fold = html.slice(folds[0].index);
  assert.match(fold, /form-advanced__hint">budget\.transferMoreDetailsHint</);
  assert.match(fold, /id="bt-category"[\s\S]*id="bt-recurring"/, 'Kategorie und Wiederholung hinter "Weitere Angaben"');

  // Speichern ohne Titel: die Umbuchung heisst nach ihren Konten.
  const element = (value = '') => ({ value, checked: false, dataset: {}, placeholder: '', addEventListener() {}, setAttribute() {}, removeAttribute() {}, parentElement: null });
  const select = Object.assign(element(''), { ownerDocument: litDocument });
  select.replaceChildren = () => {};
  const elements = {
    '#bt-category': element('financial_other'), '#bt-subcategory': select, '#bt-subcategory-group': {},
    '#bt-title': element(''), '#bt-amount': element('25'), '#bt-date': element('2026-10-24'),
    '#bt-from': element('1'), '#bt-to': element('2'),
    '#bt-recurring': element(), '#bt-confirm': element(), '#bt-save': element(),
    '#bt-interval': element('monthly'), '#bt-interval-count': element('1'), '#bt-interval-unit': {},
  };
  const gesendet = [];
  globalThis.__apiStub = { post: async (pfad, body) => { gesendet.push({ pfad, body }); return { data: {} }; } };
  const vorherClose = globalThis.__closeModal;
  globalThis.__closeModal = () => {};
  try {
    const save = wireTransferForm({ querySelector: (sel) => elements[sel] ?? null }, {
      accounts, currency: 'EUR', subcategories: {}, readOnly: () => false, onSaved() {}, onError(err) { throw err; }, onDelete: async () => {},
    });
    assert.equal(elements['#bt-title'].placeholder, 'budget.transferDefaultTitle{"from":"Giro","to":"Spar"}', 'der Platzhalter nennt den Titel, den sie bekommt');
    await save(elements['#bt-save']);
  } finally {
    delete globalThis.__apiStub;
    if (vorherClose === undefined) delete globalThis.__closeModal; else globalThis.__closeModal = vorherClose;
  }
  assert.equal(gesendet.length, 1);
  assert.equal(gesendet[0].body.title, 'budget.transferDefaultTitle{"from":"Giro","to":"Spar"}');
});

test('Budget-Trendzeile: trendTemplate zeichnet dasselbe Markup wie trendMarkup (Paritaet)', async () => {
  const { trendTemplate } = await import('../public/pages/budget/format.ts');
  const { trendMarkup } = await import('../public/utils/metric-card.ts');
  const { esc } = await import('../public/utils/html.ts');
  // Attribute in fester Reihenfolge: lit setzt gebundene Attribute hinter die statischen.
  const sorted = (/** @type {string} */ markup) => markup.replace(/<(\w+)((?:\s+[\w-]+="[^"]*")+)\s*>/g, (/** @type {string} */ _m, /** @type {string} */ tag, /** @type {string} */ attrs) =>
    `<${tag} ${[...attrs.matchAll(/[\w-]+="[^"]*"/g)].map((a) => a[0]).sort().join(' ')}>`);
  const text = '+5,00 € <b & c';
  for (const { delta, icon } of [{ delta: -3, icon: true }, { delta: 0, icon: true }, { delta: 5, icon: true }, { delta: 0, icon: false }]) {
    assert.equal(
      sorted(markupOf(trendTemplate({ delta, text, icon }))),
      sorted(trendMarkup({ delta, text: esc(text), icon })),
      `delta ${delta}, icon ${icon}`,
    );
  }
});

/** What the loader prints for a day range: the translated key with both days. */
const dayRange = (/** @type {string} */ from, /** @type {string} */ to) => `calendar.dayRangeLabel{"from":"${from}","to":"${to}"}`;

test('#2063: with a start day the page counts days into budget months, not calendar months', async () => {
  const format = await import('../public/pages/budget/format.ts');
  const { state } = budgetUi;
  const before = { startDay: state.budgetMonthStart, range: state.range, anchor: state.reportAnchor };
  state.budgetMonthStart = 27;
  try {
    assert.equal(format.monthOfDay('2026-09-27'), '2026-10');
    const summary = { month: '2026-10', income: 0, expenses: 0, balance: 0, byCategory: [], pending: { count: 0, income: 0, expenses: 0 } };
    const entry = { id: 1, amount: -5, category: 'food', date: '2026-09-27', is_pending: 0 };
    assert.equal(budgetUi.summaryWith(summary, [entry], 1).expenses, -5, 'an undo counts a day of the period');
    assert.equal(budgetUi.summaryWith(summary, [{ ...entry, date: '2026-10-27' }], 1).expenses, 0, 'and not one of the next');

    assert.equal(format.anchorForMonth('2026-03'), '2026-02-27', 'the first day of the period');
    assert.equal(format.stepAnchor('2026-02-27', 'month', 1), '2026-03-27');
    assert.equal(format.stepAnchor('2026-12-28', 'year', -1), '2025-12-27', '28 Dec 2026 is in January 2027');
    assert.equal(format.periodRangeText('2026-10'), dayRange('2026-09-27', '2026-10-26'));
    state.range = 'month';
    state.reportAnchor = '2026-09-27';
    assert.match(format.reportPeriodLabel(), /Oktober|October/);
    state.range = 'year';
    state.reportAnchor = '2026-12-28';
    assert.equal(format.reportPeriodLabel(), '2027');

    assert.equal(budgetUi.newEntryDefaultDate(null, '2026-03', '2026-10-07', 27), '2026-02-27');
    assert.equal(budgetUi.newEntryDefaultDate(null, '2026-10', '2026-10-07', 27), '2026-10-07');

    state.budgetMonthStart = 1;
    assert.equal(format.periodRangeText('2026-10'), '', 'the calendar month needs no range');
  } finally {
    state.budgetMonthStart = before.startDay;
    state.range = before.range;
    state.reportAnchor = before.anchor;
  }
});

test('#2063: the renewal forecast sums subscriptions per budget month', async () => {
  const { state } = await import('../public/pages/subscriptions/state.ts');
  const { renderAnalytics } = await import('../public/pages/subscriptions/views/analytics.ts');
  const before = { subscriptions: state.subscriptions, summary: state.summary, startDay: state.budgetMonthStart };
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-28T12:00:00Z') });
  try {
    state.summary = null;
    state.budgetMonthStart = 27;
    state.subscriptions = /** @type {any} */ ([{ id: 1, enabled: true, amount: 7, currency: 'EUR', billing_cycle: 'monthly', cycle_interval: 1, next_payment_date: '2026-10-27', end_type: 'never' }]);
    const withStart = markupOf(renderAnalytics());
    state.budgetMonthStart = 1;
    const calendar = markupOf(renderAnalytics());
    assert.equal(withStart === calendar, false);
    // 27 Oct is paid in November: the six months run from November on.
    assert.match(withStart, /Nov/);
    assert.equal(/Okt|Oct/.test(withStart), false, 'October is over on the 28th');
    assert.match(calendar, /Okt|Oct/);
    // The month named in the peak sentence and the list carries its days.
    assert.match(withStart, /2026-10-27.{1,20}2026-11-26/);
    assert.equal(calendar.includes('dayRangeLabel'), false);
  } finally {
    mock.timers.reset();
    state.subscriptions = before.subscriptions;
    state.summary = before.summary;
    state.budgetMonthStart = before.startDay;
  }
});

test('#2063: a loan month is named together with its days', () => {
  const { state } = budgetUi;
  const before = state.budgetMonthStart;
  const loan = tagesDarlehen({
    due_day: null, next_due_date: null, projected_end_month: '2027-09',
    interest: { mode: 'fixed_then_variable', monthly_payment: 100, fixed_rate: 3, followup_rate: 4, remaining_after_binding: 500, binding_end_month: '2027-01' },
  });
  state.budgetMonthStart = 27;
  try {
    assert.equal(budgetUi.loanNextDueLabel(loan), `Oktober 2026 (${dayRange('2026-09-27', '2026-10-26')})`);
    const card = budgetUi.renderLoanCard(loan);
    assert.match(card, /September 2027 \(.{1,40}2027-08-27.{1,20}2027-09-26/, 'the last installment');
    assert.match(card, /Januar 2027 \(.{1,40}2026-12-27.{1,20}2027-01-26/, 'the end of the fixed rate');
    const first = (/** @type {number | null} */ due_day) => markupOf(budgetUi.loanReportDetails({ ...loan, start_month: '2026-10', due_day }));
    assert.match(first(null), /Oktober 2026 \(.{1,40}2026-09-27.{1,20}2026-10-26/, 'the report names the same month as the card');
    assert.doesNotMatch(first(28), /Oktober 2026 \(/, 'with a due day the first month is a calendar month');
    state.budgetMonthStart = 1;
    assert.equal(budgetUi.loanNextDueLabel(loan), 'Oktober 2026', 'the calendar month needs no range');
  } finally {
    state.budgetMonthStart = before;
  }
});
