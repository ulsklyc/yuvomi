/**
 * Budget-UI-Verträge (UX/UI-Audit Budget-Modul).
 *
 * Pinnt die Invarianten der Audit-Fixes fest, damit sie nicht stillschweigend
 * zurückfallen: eine Quelle für Monatsnavigation/Neu-Aktion je Untertab, das
 * Datum neuer Einträge folgt dem angezeigten Monat, Tab-Leisten tragen echtes
 * ARIA, Charts haben Textalternativen, keine Farb- oder Textliterale im JS.
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { litDocument, markupOf, mountedMarkup, nodesMarkup } from './lit-markup.js';
import { readFileSync, readdirSync } from 'node:fs';
import { withoutHtmlComments, withoutCommentsKeepingLines } from './source-text.js';
import { eachRule } from './css-rules.js';
import { installMiniDom } from './mini-dom.js';
import { pageSourceFiles, pageSource, budgetPartSource } from './page-files.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r/g, '');

const budget = pageSource('budget');
const stats = budgetPartSource('stats.ts');
const plans = budgetPartSource('plans.ts');
const subscriptions = pageSource('subscriptions');
const splitExpenses = pageSource('split-expenses');
// Der Einstieg der Aufteilung allein: render() bis zum ersten Laden.
const splitIndex = read('../public/pages/split-expenses/index.ts');
const splitRenderStart = splitIndex.indexOf('export async function render(');
const splitRenderEnd = splitIndex.indexOf('await loadInitial();', splitRenderStart);
assert.ok(splitRenderStart >= 0 && splitRenderEnd > splitRenderStart,
  'split-expenses/index.ts: render() und darin "await loadInitial();" muessen stehen - sonst misst der Ausschnitt still das Falsche');
const splitRender = splitIndex.slice(splitRenderStart, splitRenderEnd);
const housekeeping = pageSource('housekeeping');
const money = read('../public/utils/money.js');
const layoutCss = read('../public/styles/layout.css');
const tokensCss = read('../public/styles/tokens.css');
const budgetCss = read('../public/styles/budget.css');
// Die geteilten Auswertungs-Bauteile (.panel-head, .segmented, .metric-grid,
// .metric-card) stehen seit der Namensbereinigung in panel.css - sie sind
// app-weites Vokabular, kein Budget-Baustein. Die Kompaktstufen, die am
// Container der Budget-Seite haengen, stehen weiter in budget.css.
const panelCss = read('../public/styles/panel.css');
const subscriptionsCss = read('../public/styles/subscriptions.css');
const splitCss = read('../public/styles/split-expenses.css');

// Fuer den Verhaltenstest des Zeitraum-Kopfs (#1164) wird budget.js WIRKLICH
// geladen (Browser-Loader, siehe npm-Skript), statt nur als Text gelesen -
// geprueft werden gerendertes Markup und die echte Sync-Funktion. budget.js
// zieht am Modulkopf echte Browser-Module (u. a. das Custom Element
// category-manager.js); der Minimal-Stub deckt genau deren Modul-Ladezeit ab,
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
const { todayKey } = await import('../public/shared/date.js');

// --------------------------------------------------------
// Monatsnavigation und Neu-Aktion je Untertab
// --------------------------------------------------------

test('TAB_CAPS ist die einzige Quelle für Monatsnavigation und Neu-Aktion', () => {
  const table = budget.match(/const TAB_CAPS = \{[\s\S]*?\n\};/);
  assert.ok(table, 'TAB_CAPS-Tabelle fehlt');

  // Jeder Tab der Leiste muss einen Eintrag haben, sonst fällt er auf den
  // Budget-Default zurück und bekommt stillschweigend fremde Bedienelemente.
  for (const id of ['budget', 'accounts', 'plan', 'subscriptions', 'loans', 'reports', 'split-expenses']) {
    assert.match(table[0], new RegExp(`'${id}':`), `TAB_CAPS ohne Eintrag für '${id}'`);
  }

  // Zeitbezug nur dort, wo der Zeitraum den Inhalt bestimmt. Berichte tragen ihn
  // seit der Zusammenführung mit — sie hatten vorher einen eigenen Stepper.
  for (const id of ['budget', 'plan', 'reports']) {
    assert.match(table[0], new RegExp(`'${id}':\\s*\\{ month: true`), `'${id}' braucht den Kopf-Stepper`);
  }
  for (const id of ['accounts', 'subscriptions', 'loans', 'split-expenses']) {
    assert.match(table[0], new RegExp(`'${id}':\\s*\\{ month: false`), `'${id}' darf keine Monatsnavigation zeigen`);
  }

  // Berichte kennt keine Neu-Aktion — dort bleiben Toolbar-Button und FAB weg.
  assert.match(table[0], /'reports':\s*\{ month: true,\s*range: true,\s*add: null/);
});

test('der Kopf-Slot bleibt auf jedem Tab besetzt', () => {
  // Eine Lücke im Kopf las sich als „der zuletzt gewählte Monat gilt weiter".
  // Regel statt Aufzählung: jeder Tab ohne Stepper braucht einen Kontexttext.
  const table = budget.match(/const TAB_CAPS = \{[\s\S]*?\n\};/);
  for (const entry of table[0].matchAll(/'([a-z-]+)':\s*\{([^}]*)\}/g)) {
    const [, id, caps] = entry;
    if (/month:\s*true/.test(caps)) continue;
    // EINE Ausnahme, mit Grund (#1775, Punkt 7): die Aufteilung. Ihr Kopf
    // sagte "Alle Gruppen", direkt darunter stehen seit R17 die Kennzahlen der
    // GEWAEHLTEN Gruppe - die Notiz behauptete das Falsche. Was fuer den
    // ganzen Reiter gilt, laesst sich dort in keinem Satz sagen: die Summe
    // aller Gruppen traegt ihr eigenes Etikett in der Gruppenwahl, die
    // gewaehlte Gruppe ihre Ueberschrift.
    if (id === 'split-expenses') {
      assert.doesNotMatch(caps, /note:/, 'die Aufteilung traegt keine Kopfnotiz mehr - sie widersprach den Zahlen darunter');
      continue;
    }
    assert.match(caps, /note:\s*'budget\.periodNote/, `'${id}' hat weder Stepper noch Kontexttext`);
  }
  // Der Satz ist damit tot und steht in keiner Sprache mehr.
  for (const file of readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json'))) {
    assert.doesNotMatch(read(`../public/locales/${file}`), /"periodNoteSplit"/, `${file} traegt den toten Schluessel noch`);
  }
  // Und der Kontexttext wird auch wirklich geschaltet.
  assert.match(budget, /note\.hidden = !caps\.note/);
  assert.match(budget, /note\.textContent = t\(caps\.note\)/);
});

test('Monats-Bedienelemente werden als Block geschaltet, nicht einzeln', () => {
  // Der frühere Bug: prev/next versteckt, Label und "Aktuell" blieben stehen.
  const block = budget.match(/\['#budget-prev', '#budget-next', '#budget-today', '#budget-label'\][\s\S]{0,220}/);
  assert.ok(block, 'Monats-Bedienelemente werden nicht gemeinsam geschaltet');
  assert.match(block[0], /el\.hidden = !caps\.month/);
});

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
  const ids = [...budgetUi.monthNavHtml().matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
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

// PR #1200 Review, Befund 5: monthNavHtml() rendert den Reset ohne
// .is-current/inert, und ohne diese Gegenmassnahme blitzt er bei jedem
// frischen Laden von /budget sichtbar auf, bevor renderBody() ihn nach dem
// ersten Laden wieder korrekt einstellt.
test('render() synchronisiert „Aktuell" VOR dem ersten Laden, gegen das Aufblitzen (Befund 5)', () => {
  const renderStart = budget.indexOf('export async function render(container, { user }) {');
  const loadIdx = budget.indexOf('await Promise.all([loadMonth(state.month), loadAccounts()]);');
  assert.ok(renderStart > -1 && loadIdx > -1, 'render()/Promise.all-Aufruf nicht gefunden');
  const syncIdx = budget.indexOf('syncCurrentButton();', renderStart);
  assert.ok(syncIdx > -1 && syncIdx < loadIdx,
    'syncCurrentButton() muss zwischen dem Beginn von render() und dem ersten Laden aufgerufen werden');
});

test('das Modul führt genau eine Zeitachse', () => {
  // Vorher hielt budget-stats.js einen eigenen anchor: Budget auf März gestellt,
  // Wechsel auf Berichte zeigte Juli. Der Anker lebt jetzt im Modul-State und
  // wird beim Tabwechsel in beide Richtungen angeglichen.
  // Seit #829 Teil 3 heisst die Frage nach dem heutigen Tag `todayKey()` - sie
  // folgt der Haushaltszone, waehrend `toLocalDateKey` der reine Konverter blieb.
  // Die Zusicherung ist dieselbe: der Anker startet auf heute.
  assert.match(budget, /reportAnchor:\s*todayKey\(\)/);
  // Der ANGEFRAGTE Monat, nicht der gezeigte (#1781) - gefahren weiter unten.
  assert.match(budget, /state\.reportAnchor = anchorForMonth\(requestedMonth\(\)\)/, 'Hinweg Budget → Berichte fehlt');
  assert.match(budget, /const ym = state\.reportAnchor\.slice\(0, 7\)/, 'Rückweg Berichte → Budget fehlt');

  // Das Panel darf keinen eigenen Zeitraumwähler mehr aufbauen.
  assert.doesNotMatch(stats, /data-step=/, 'budget-stats.js baut wieder einen zweiten Stepper');
  assert.doesNotMatch(stats, /budget-stats__period/, 'der Zeitraum gehört in den geteilten Kopf');
  assert.match(stats, /view\.anchor = ctx\.anchor/, 'der Anker muss vom Modul kommen');
  // Seit R24 (G4-Budget-P2-5) waehlt der Kopf auch die Aufloesung - das Panel
  // traegt kein zweites Bedienelement fuer die Zeit mehr.
  assert.doesNotMatch(stats, /budget-stats__ranges|role="tablist"/, 'kein Segment Woche/Monat/Jahr im Panel');
  assert.match(budget, /range: state\.range,/, 'die Aufloesung kommt vom Modul');
});

test('EIN Anlege-Knopf: der FAB traegt Sichtbarkeit, Aktion und Nomen des Tabs (Kanon D3)', () => {
  // Seit Runde 7 (Komponenten-Kanon D3) gibt es keinen handgeschriebenen
  // Kopfknopf (#budget-add, .toolbar-new-btn) mehr: der FAB dockt am
  // Zeigergeraet selbst in den Kopf. Er liest DIESELBE Variable `add` (TAB_CAPS
  // plus Archiv-Sperre der Aufteilung) - nicht jeder Tab seine eigene Bedingung.
  const code = withoutHtmlComments(budget);
  assert.doesNotMatch(code, /id="budget-add"/, 'der eigene Kopfknopf ist zurueck');
  assert.match(budget, /const add = splitBlocked \? null : caps\.add;/);
  assert.match(budget, /const addLabel = add \? t\(add\) : ''/);
  const sync = budget.slice(budget.indexOf('function syncAddAction()'), budget.indexOf('/* ZWEI SKALEN STATT EINER'));
  assert.match(sync, /setPageFabAction\(fab, \{[\s\S]*?hidden: !add,[\s\S]*?label: addLabel,[\s\S]*?dockLabel: add \? t\(caps\.label\)/,
    'Sichtbarkeit, aria-label und Nomen laufen gemeinsam ueber setPageFabAction');
  // Kein Rückfall auf die alten Ausschluss-Listen.
  assert.doesNotMatch(budget, /splitActive \|\| subscriptionsActive/);
});

test('jeder Budget-Tab mit Neu-Aktion nennt ein Nomen aus newLabel.* (kein nacktes "+")', () => {
  // Vorher trugen nur "Budget" und "Aufteilung" ein Wort; Plan, Konten, Abos
  // und Darlehen dockten ein nacktes Plus an (Re-Critique 2026-09-27, A8 P2-1).
  const de = JSON.parse(read('../public/locales/de.json'));
  const table = budget.match(/const TAB_CAPS = \{([\s\S]*?)\n\};/)?.[1];
  assert.ok(table, 'TAB_CAPS-Tabelle fehlt');
  const rows = [...table.matchAll(/^\s*'([\w-]+)':\s*\{([^}]*)\}/gm)];
  assert.ok(rows.length >= 7, `nur ${rows.length} Tabs gefunden - der Scanner misst nichts`);
  for (const [, tab, body] of rows) {
    if (/add:\s*null/.test(body)) continue;
    const noun = body.match(/label:\s*'newLabel\.(\w+)'/)?.[1];
    assert.ok(noun, `Tab ${tab}: Neu-Aktion ohne Nomen (label: 'newLabel.*')`);
    assert.ok(de.newLabel?.[noun], `Tab ${tab}: newLabel.${noun} fehlt in de.json`);
    assert.ok(de.newLabel[noun].split(/\s+/).length <= 2, `Tab ${tab}: "${de.newLabel[noun]}" ist ein Satz, kein Nomen`);
  }
});

test('hidden greift bei geteilten Bedienelementen trotz display-Klasse', () => {
  // `.page-fab { display:flex }` bzw. `.btn { display:inline-flex }` schlagen
  // das UA-`[hidden]` bei gleicher Spezifität — ohne Guard bleibt der FAB auf
  // dem Berichte-Tab sichtbar. Seit UX-Audit R2 deckt der Guard auch
  // `.form-group` ab (RRULE-Endefelder, Audit A1-10).
  //
  // `[^{}]*\{` statt eines Zeichenabstands: geprüft werden soll, dass Selektor
  // und Deklaration im SELBEN Regelblock stehen - kein `}` und kein zweites `{`
  // dazwischen. Das frühere `[\s\S]{0,120}` maß stattdessen die Länge der
  // Selektorliste und schlug damit bei jeder legitimen Ergänzung an; die Liste ist
  // aber ausdrücklich zum Wachsen gedacht (bei `.list-bulkbar` war sie 141
  // Zeichen lang und der Guard rot, obwohl die Struktur korrekt war).
  // `.list-bulkbar` stand hier, solange sie ein dauerhafter, leerer Knoten im
  // Seitenfluss war. Seit Etappe 5 wird sie angelegt und entfernt
  // (utils/bulk-pill.js) und trägt nie `hidden` - ein Eintrag für einen
  // Zustand, den niemand setzt, prüft nichts.
  //
  // SEIT D13 (Critique R21) EINE REGEL FUER ALLE: `[hidden]:not([hidden=
  // "until-found"]) { display: none !important }` in reset.css. Die Liste
  // `.page-fab[hidden], .btn[hidden], .form-group[hidden], ...` in layout.css
  // ist gegangen; verlangt wird die globale Regel.
  assert.match(readFileSync(new URL('../public/styles/reset.css', import.meta.url), 'utf8'),
    /\[hidden\]:not\(\[hidden="until-found"\]\) \{\s*display: none !important;/,
    'die globale [hidden]-Regel fehlt in reset.css');
});

// --------------------------------------------------------
// Datum neuer Einträge
// --------------------------------------------------------

test('neue Einträge landen im angezeigten Monat, nicht im heutigen', () => {
  // GEPRÜFT WIRD DIE HERKUNFT, NICHT DIE SCHREIBWEISE. Die Vorgängerfassung
  // verlangte die Zeile buchstabengetreu
  // (`state.month === todayMonth ? today : ...`) und schlug deshalb an, als die
  // Regel unverändert nach shared/date.js zog - ein Guard, der ein Refactoring
  // ohne Verhaltensänderung als Verstoß meldet, hat die falsche Ebene.
  // Verlangt wird jetzt: der Standardwert stammt aus der hausweiten Regel,
  // angewandt auf den angezeigten Monat.
  assert.match(budget, /defaultDateInPeriod/,
    'das Standarddatum kommt nicht mehr aus defaultDateInPeriod() (shared/date.js)');
  // Seit #1775 rechnet newEntryDefaultDate(): der Zeitraum des Aufrufers (die
  // Statistik), sonst der angezeigte Monat - als Programm weiter unten geprueft.
  assert.match(budget, /period\?\.from \? period : monthPeriodKeys\(month\)/,
    'ohne eigenen Zeitraum ist es nicht mehr der angezeigte Monat');
  assert.match(budget, /const defaultDate = newEntryDefaultDate\(period, state\.month, today\);/,
    'defaultDate wird nicht mehr aus der Regel abgeleitet');
  // Das Datumsfeld muss den abgeleiteten Wert nutzen, nicht mehr `today`.
  assert.match(budget, /id="bm-date"\s*\n?\s*value="\$\{isEdit \? entry\.date : defaultDate\}"/);
  assert.doesNotMatch(budget, /id="bm-date"[\s\S]{0,80}entry\.date : today\}/);
});

// --------------------------------------------------------
// Tab-Leisten und Filter-ARIA
// --------------------------------------------------------

test('keine Umschalter-Leiste im Modul versteckt sich hinter role="group"', () => {
  // REGEL statt Allowlist. Die Vorgängerfassung nannte drei Selektoren
  // (.budget-tabs, .budget-scope, .budget-stats__ranges) und übersah damit genau
  // die beiden Leisten, die role="group" trugen und ohne Pfeiltasten-Navigation
  // dastanden - Darlehensstatus und Gruppenstatus. Eine Allowlist deckt N
  // Dateien ab, nicht die Regel.
  //
  // Die Regel: wer eine Auswahl anbietet, benennt sie auch so. role="group" ist
  // ein Sammelbehälter ohne Auswahlsemantik; Leisten gehören auf role="tablist"
  // (Sichtwechsel) oder role="radiogroup" (Einfachauswahl) - und landen damit
  // automatisch im Guard darunter.
  for (const [file, src] of BUDGET_PAGES) {
    for (const bar of withoutComments(src).matchAll(/role="group"[\s\S]{0,900}?<\/div>/g)) {
      assert.doesNotMatch(
        bar[0],
        /aria-selected=|aria-pressed=|aria-checked=/,
        `${file}: eine Leiste mit role="group" meldet einen Auswahlzustand - `
        + 'role="tablist" (Sicht) oder role="radiogroup" (Wert) benennt das richtig',
      );
    }
  }
});

test('jede Umschalter-Leiste des Moduls läuft durch die geteilte Verhaltensschicht', () => {
  // Ohne wireTablist gibt es Roving-Tabindex ohne Pfeiltasten — eine Falle, aus
  // der Tastaturnutzer nicht mehr herauskommen. Der Guard leitet die Leisten aus
  // dem Markup ab, statt sie aufzuzählen: eine neue Leiste ist automatisch erfasst.
  const wired = BUDGET_PAGES.flatMap(([, src]) =>
    [...src.matchAll(/wireTablist\(\s*[^)]*?querySelector\('([^']+)'\)/g)].map((m) => m[1]));

  for (const [file, src] of BUDGET_PAGES) {
    for (const bar of src.matchAll(/<div class="([^"]+)"([^>]*)role="(tablist|radiogroup)"/g)) {
      const [, classes, attrs] = bar;
      const id = attrs.match(/id="([^"]+)"/)?.[1];
      const selectors = [...classes.trim().split(/\s+/).map((c) => `.${c}`), ...(id ? [`#${id}`] : [])];
      assert.ok(
        selectors.some((s) => wired.includes(s)),
        `${file}: Leiste "${classes}" ist an keinem wireTablist verdrahtet (${selectors.join(' / ')})`,
      );
    }
  }
  // Der Scope-Umschalter muss dafür data-tab-id tragen (nicht mehr data-scope).
  assert.doesNotMatch(budget, /data-scope=/);
});

test('es gibt genau eine Umschalter-Optik im Modul', () => {
  // Vier Optiken für dieselbe Frage - getönte Kapsel, eckig gefülltes Rechteck,
  // weiße Kachel, umrandete Pille - hießen, dass derselbe Zustand pro Tab anders
  // aussah. .segmented ist der Baustein; wer eine Leiste baut, greift ihn.
  assert.ok(/\n\.segmented\s*\{/.test(panelCss), '.segmented fehlt in panel.css');
  assert.ok(/\n\.segmented__item\s*\{/.test(panelCss), '.segmented__item fehlt');

  for (const [file, src] of BUDGET_PAGES) {
    for (const bar of src.matchAll(/<div class="([^"]+)"([^>]*)role="(tablist|radiogroup)"/g)) {
      const [, classes] = bar;
      // Die Haupt-Tabs und der Scope-Umschalter tragen die app-weite Pillen-
      // Grammatik (sub-tabs.css) - sie sitzen in der Toolbar, nicht im Panel.
      if (/budget-tabs|budget-scope|budget-color-picker/.test(classes)) continue;
      assert.match(
        classes,
        /segmented/,
        `${file}: Leiste "${classes}" baut eine eigene Optik statt .segmented`,
      );
    }
  }

  // Und die abgelösten Optiken kommen nicht zurück.
  const liveCss = withoutComments(budgetCss);
  for (const dead of ['budget-loans__filter\\b', 'budget-stats__range\\b']) {
    assert.doesNotMatch(liveCss, new RegExp(`\\.${dead}`), `.${dead} ist durch .segmented ersetzt`);
  }
});

test('das Touch-Maß der Umschalter kommt aus dem Token, nicht aus der Leiste', () => {
  // Die abgelösten Leisten lagen bei 40px (Zeitraum) und 28px (Nur-Ausgaben).
  const item = panelCss.match(/\n\.segmented__item\s*\{([^}]*)\}/);
  assert.ok(item, '.segmented__item fehlt');
  assert.match(item[1], /min-height:\s*var\(--target-base\)/);
});

test('R24 G4-Budget-P2-5: der Bereich der Statistik ist eine Wahl am Zeitraum im Kopf, ein Menue mit Haken', () => {
  const nav = budgetUi.monthNavHtml();
  const label = nav.indexOf('id="budget-label"');
  const trigger = nav.indexOf('id="budget-range-trigger"');
  assert.ok(label > 0 && trigger > label, 'die Wahl steht hinter dem Wert des Steppers');
  assert.match(nav, /<span class="budget-nav__range" id="budget-range-slot" hidden>/, 'verborgen, bis ein Reiter Bereiche hat');
  assert.match(nav, /popovertarget="budget-range-menu" aria-haspopup="menu" aria-expanded="false"/);
  assert.equal((nav.match(/role="menuitemradio"/g) ?? []).length, 3, 'Woche, Monat, Jahr');
  assert.match(nav, /<button (?=[^>]*aria-checked="true")(?=[^>]*class="popover-menu__item")(?=[^>]*data-stats-range="month")/, 'der Bereich des Moduls ist angehakt');
  assert.match(budget, /const rangeSlot = _container\.querySelector\('#budget-range-slot'\);\n\s*if \(rangeSlot\) rangeSlot\.hidden = !caps\.range;/, 'nur auf dem Reiter mit Bereichen sichtbar');
  assert.match(budget, /'reports':\s+\{ month: true,\s+range: true/);
});

test('Einfachauswahl-Leisten melden ihren Zustand über aria-checked', () => {
  // Darlehensstatus, Gruppenstatus und Kontofarbe wählen EINEN Wert, sie
  // wechseln keine Sicht: aria-checked in einer radiogroup, nicht aria-pressed
  // in einem role="group". Der Zustand muss angesagt werden - reine Einfärbung
  // ist für Screenreader kein Kanal.
  assert.match(budget, /role="radio" data-tab-id="\$\{id\}" aria-checked="\$\{on\}"/, 'Darlehensstatus');
  assert.match(splitExpenses, /role="radio" data-tab-id="\$\{id\}" aria-checked="\$\{on\}"/, 'Gruppenstatus');
  assert.match(budget, /role="radio"[\s\S]{0,200}aria-checked="\$\{on\}"/, 'Kontofarbe');
  // Der Filter-Trichter je Darlehenskarte steht seit D6 (Critique 2026-10-16)
  // als Eintrag im Mehr-Knopf - ein Umschalter, der seinen Zustand als
  // menuitemcheckbox (aria-checked aus `checked`) ansagt; gerendert prueft ihn
  // test-budget-readonly-ui (Darlehenskarte).
  assert.match(budget, /action: 'loan-filter'[\s\S]{0,200}checked: state\.loanFilterId === loan\.id/);
});

// --------------------------------------------------------
// Charts: Textalternative, Palette, Achsen
// --------------------------------------------------------

test('Trendkurve und Donut haben eine Textalternative mit Werten', () => {
  // Rein visuelle Diagramme ohne sr-only-Zusammenfassung sind für
  // Screenreader-Nutzer leer — der Budget-Tab macht es mit chartSummary vor.
  assert.match(budget, /class="sr-only">\$\{chartSummary\(/);
  assert.match(stats, /statsTrendSummary/);
  assert.match(stats, /statsDonutSummary/);
  assert.match(stats, /<p class="sr-only">\$\{summary\}<\/p>/);
  // Die SVGs selbst sind dann dekorativ und dürfen nicht doppelt angesagt werden.
  // Die Klassenliste darf wachsen (`chart` seit 2026-09-26), geprueft wird aria-hidden.
  assert.match(stats, /class="(?:[^"]*\s)?budget-stats__trend"[\s\S]{0,120}aria-hidden="true"/);
  assert.match(stats, /class="budget-stats__donut" aria-hidden="true"/);
});

test('Donut-Palette wiederholt keine Farbe und borgt keine Modul-Akzente', () => {
  // Die Palette steht seit der Critique 2026-10-16 (D9) an EINER Stelle, die
  // Uebersicht, Plan und Statistik teilen; die Statistik bezieht sie von dort.
  const colorsSrc = read('../public/utils/budget-category-colors.js');
  const palette = colorsSrc.match(/export const CATEGORY_SERIES_COLORS = Object\.freeze\(\[[\s\S]*?\]\);/);
  assert.ok(palette, 'CATEGORY_SERIES_COLORS fehlt');
  assert.match(stats, /const DONUT_COLORS = CATEGORY_SERIES_COLORS;/, 'die Statistik nimmt die geteilte Palette');
  assert.doesNotMatch(palette[0], /--module-/, 'Modul-Akzente tragen eine andere Bedeutung');
  const colors = [...palette[0].matchAll(/--chart-series-\d/g)].map((m) => m[0]);
  assert.equal(new Set(colors).size, colors.length, 'doppelte Farbe in der Palette');
  // Segmente über die Palettengröße hinaus werden gebündelt statt eingefärbt.
  assert.match(stats, /const DONUT_SEGMENTS = DONUT_COLORS\.length/);
  assert.match(stats, /statsOtherCategories/);
  // R19: das Segment traegt die Farbe SEINER Kategorie (Katalogstelle), die
  // Sammelscheibe die neutrale - kein Rang, kein Modulo-Recycling.
  assert.match(stats, /stroke="\$\{e\.color\}"/, 'jedes Segment in der Farbe seiner Kategorie');
  assert.match(stats, /color: categoryColor\(colors, c\.category\)/);
  assert.match(stats, /value: restValue, color: CATEGORY_OTHER_COLOR/, 'die Sammelscheibe ist neutral');
  assert.match(stats, /Math\.max\(frac \* C - gap, 0\.5\)/, '2px-Fugen zwischen den Segmenten');
});

/* R19 (Critique 2026-10-16, Ringpalette): bei Deuteranopie lagen Orange und
 * Ocker (dE2000 0,9) sowie Indigo und Blau (1,9) im hellen Thema praktisch
 * aufeinander. Simuliert wird nach Machado et al. (2009, Schwere 1,0) auf
 * linearem RGB; jedes Paar der Palette muss bei Deuteranopie UND Protanopie
 * mindestens dE 8 auseinanderliegen, in beiden Themes. */
test('R19: die Datenreihen bleiben bei Rot-Gruen-Schwaeche unterscheidbar', async () => {
  const toLin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const toSrgb = (c) => { c = Math.min(1, Math.max(0, c)); return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055); };
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const M = {
    deut: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
    prot: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  };
  const sim = (c, m) => { const l = c.map(toLin); return m.map((r) => toSrgb(r[0] * l[0] + r[1] * l[1] + r[2] * l[2])); };
  function lab(c) {
    const [r, g, b] = c.map(toLin);
    let x = (r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047, y = r * 0.2126 + g * 0.7152 + b * 0.0722, z = (r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883;
    const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
    [x, y, z] = [f(x), f(y), f(z)];
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  }
  function de2000([L1, a1, b1], [L2, a2, b2]) {
    const rad = Math.PI / 180, C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cb = (C1 + C2) / 2;
    const G = 0.5 * (1 - Math.sqrt(Cb ** 7 / (Cb ** 7 + 25 ** 7)));
    const a1p = a1 * (1 + G), a2p = a2 * (1 + G), C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
    const h = (b, a) => { const v = Math.atan2(b, a) / rad; return v < 0 ? v + 360 : v; };
    const h1p = h(b1, a1p), h2p = h(b2, a2p);
    const dL = L2 - L1, dC = C2p - C1p;
    let dh = h2p - h1p; if (C1p * C2p === 0) dh = 0; else if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
    const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin(dh / 2 * rad);
    const Lb = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2;
    let hb = h1p + h2p; if (C1p * C2p !== 0) { if (Math.abs(h1p - h2p) > 180) hb += h1p + h2p < 360 ? 360 : -360; hb /= 2; }
    const T = 1 - 0.17 * Math.cos((hb - 30) * rad) + 0.24 * Math.cos(2 * hb * rad) + 0.32 * Math.cos((3 * hb + 6) * rad) - 0.2 * Math.cos((4 * hb - 63) * rad);
    const Sl = 1 + 0.015 * (Lb - 50) ** 2 / Math.sqrt(20 + (Lb - 50) ** 2), Sc = 1 + 0.045 * Cbp, Sh = 1 + 0.015 * Cbp * T;
    const Rt = -2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7)) * Math.sin(60 * Math.exp(-(((hb - 275) / 25) ** 2)) * rad);
    return Math.sqrt((dL / Sl) ** 2 + (dC / Sc) ** 2 + (dH / Sh) ** 2 + Rt * (dC / Sc) * (dH / Sh));
  }
  const block = (re) => {
    const m = tokensCss.match(re);
    assert.ok(m, `Block fehlt: ${re}`);
    return Array.from({ length: 7 }, (_, i) => m[0].match(new RegExp(`--_chart-series-${i + 1}:\\s*(#[0-9A-Fa-f]{6})`))[1]);
  };
  const themes = {
    hell: block(/--_chart-series-1: #4F4DC9[\s\S]*?--_chart-series-7: #[0-9A-Fa-f]{6}/),
    dunkel: block(/--_chart-series-1: #7D7AFF;[\s\S]*?--_chart-series-7: #[0-9A-Fa-f]{6}/),
  };
  for (const [name, pal] of Object.entries(themes)) {
    for (let i = 0; i < pal.length; i++) for (let j = i + 1; j < pal.length; j++) {
      const a = rgb(pal[i]), b = rgb(pal[j]);
      for (const kind of ['deut', 'prot']) {
        const d = de2000(lab(sim(a, M[kind])), lab(sim(b, M[kind])));
        assert.ok(d >= 8, `${name}: Serie ${i + 1}/${j + 1} bei ${kind} nur dE ${d.toFixed(1)}`);
      }
    }
  }

  // R20 (Entscheidung Ulas 2026-10-18): bei TRITANOPIE liegen Petrol/Gruen
  // (2/7, dE 5,6) und Orange/Magenta (3/6, 6,2) unter 8. Keine neuen Farben -
  // jedes solche Paar hat genau eine schraffierte Seite (TEXTURED_SERIES).
  const trit = [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]];
  const { TEXTURED_SERIES } = await import('../public/utils/budget-category-colors.js');
  assert.ok(Array.isArray(TEXTURED_SERIES), 'TEXTURED_SERIES fehlt');
  const close = [];
  for (const [name, pal] of Object.entries(themes)) {
    for (let i = 0; i < pal.length; i++) for (let j = i + 1; j < pal.length; j++) {
      const d = de2000(lab(sim(rgb(pal[i]), trit)), lab(sim(rgb(pal[j]), trit)));
      if (d < 8) {
        close.push(`${i + 1}/${j + 1}`);
        assert.ok(TEXTURED_SERIES.includes(i) !== TEXTURED_SERIES.includes(j),
          `${name}: Serie ${i + 1}/${j + 1} bei Tritanopie dE ${d.toFixed(1)} - genau eine Seite braucht die Schraffur`);
      }
    }
  }
  assert.ok(close.includes('2/7'), `Reichweite: Petrol/Gruen ist das gemessene Paar (${close.join(', ')})`);
});

test('R20: die Schraffur folgt der Kategorie in Ring, Balken und Plan', async () => {
  const { categoryTexture, TEXTURED_SERIES } = await import('../public/utils/budget-category-colors.js');
  const index = new Map([['a', 1], ['b', 6], ['c', -1]]);
  assert.equal(categoryTexture(index, 'b'), TEXTURED_SERIES.includes(6) ? 'hatch' : null);
  assert.equal(categoryTexture(index, 'a'), null);
  assert.equal(categoryTexture(index, 'c'), null, 'die Sammelscheibe bleibt glatt');
  assert.equal(categoryTexture(index, 'x'), null);
  // Jede Stelle, die die Kategoriefarbe malt, setzt auch die Textur.
  const budget = pageSource('budget');
  assert.match(budget, /optionalAttr\('data-texture', kind === 'expenses' \? categoryTexture\(colors, r\.category\)/, 'Uebersicht: Kategoriebalken');
  assert.match(budget, /optionalAttr\('data-texture', parentTexture/, 'Uebersicht: Unterkategorien');
  assert.match(budget, /categoryTexture: \(category\) => categoryTexture\(/, 'Plan bekommt die Textur');
  assert.match(budgetPartSource('plans.ts'), /optionalAttr\('data-texture', texture \?\? ''\)/, 'Planbalken');
  assert.match(stats, /texture: categoryTexture\(colors, c\.category\)/, 'Donut-Segmente');
  assert.match(stats, /stroke="url\(#budget-donut-\$\{e\.texture\}\)"/, 'das Segment malt das Muster');
  assert.match(stats, /<pattern id="budget-donut-hatch"/);
  assert.match(stats, /optionalAttr\('data-texture', texture \?\? ''\)/, 'Statistik: Kategoriebalken');
  // Das CSS malt sie - in Balken und Plan, mit Ausgleich der scaleX-Stauchung.
  const css = read('../public/styles/budget.css');
  const rules = [...eachRule(css)];
  const fill = rules.find((r) => r.selector.split(',').map((x) => x.trim()).includes('.budget-bar-row__fill[data-texture="hatch"]') && /background-image:/.test(r.body));
  assert.ok(fill && /var\(--chart-texture-ink\)/.test(fill.body), 'Balken: Schraffur aus --chart-texture-ink');
  assert.ok(fill.selector.includes('.budget-plan-row[data-texture="hatch"] .budget-plan-row__fill'), 'Planbalken in derselben Regel');
  assert.ok(rules.some((r) => r.selector === '.budget-bar-row__fill[data-texture="hatch"]' && /background-size: calc\(var\(--chart-texture-tile\) \/ var\(--bar-scale\)\)/.test(r.body)), 'Kachel gegen scaleX ausgeglichen');
  assert.ok(rules.some((r) => r.selector === '.budget-stats__hatch-line' && /fill: var\(--chart-texture-ink\)/.test(r.body)), 'Donut-Muster');
});

test('die Datenreihen-Tokens existieren in beiden Themes', () => {
  for (let i = 1; i <= 7; i++) {
    assert.match(tokensCss, new RegExp(`--chart-series-${i}:\\s*var\\(--_chart-series-${i}\\)`));
  }
  // Basis + zwei Dark-Blöcke (@media und [data-theme="dark"]).
  const defs = [...tokensCss.matchAll(/--_chart-series-1:/g)];
  assert.equal(defs.length, 3, 'Dark-Mode-Variante fehlt in einem der beiden Dark-Blöcke');
});

/**
 * Keine Datenreihe darf sich mit dem Modulton der Seite decken, die sie zeigt.
 *
 * WARUM DER GUARD DARÜBER NICHT GRIFF: der Nachbar oben („borgt keine
 * Modul-Akzente") prüft den NAMEN - dass kein `--module-*` in DONUT_COLORS
 * steht. Genau das war erfüllt, während `--_chart-series-2` seit dem
 * Familientoene-Umbau BUCHSTÄBLICH derselbe Hexwert war wie `--_family-money`
 * (#0F766E light, #2DD4BF dark) - der Modulton des Budgets, in dem die Palette
 * läuft. Ein Konto in „Türkis" war dort nicht vom Chrome zu unterscheiden. Der
 * Guard war grün und die Regel verletzt, weil er die falsche Ebene maß.
 * Gemessen wird deshalb der WERT, und zwar wahrnehmungsnah (CIEDE2000), nicht
 * per Stringvergleich: die nächste Deckung wäre sonst schon mit einem um 1
 * verschobenen Kanal wieder unsichtbar.
 *
 * WARUM ER NUR DIE CHART-NUTZENDEN MODULE PRÜFT: Serie 3 deckt sich mit
 * --_family-kitchen und Serie 7 mit --_family-work (dE 1.9), beide bewusst
 * stehengelassen - Küche und Aufgaben haben keine Diagramme, die Deckung ist
 * dort folgenlos. Das ist die Ausnahme MIT Verfallsdatum an beiden Enden:
 * bekommt eine Küchen- oder Aufgabenseite ein Diagramm, findet dieser Guard die
 * Serie im selben Lauf, ohne dass jemand daran denken muss. Guard-Ebene 2
 * (Struktur, aus deklarativer Quelle: router.js + tokens.css).
 */
test('keine Datenreihe deckt sich mit dem Modulton einer Seite, die Diagramme zeigt', () => {
  // 1. Welche Seiten beziehen die Palette überhaupt? Aus dem Quelltext, nicht
  //    aus einer Liste hier - eine Liste wäre wieder die Allowlist von oben.
  const users = pageSourceFiles()
    // Seit der Critique 2026-10-16 steht die Budget-Palette in
    // utils/budget-category-colors.js: wer sie importiert, bezieht sie.
    .filter((f) => {
      const src = read(`../public/pages/${f}`);
      return src.includes('--chart-series-') || src.includes('/utils/budget-category-colors.js');
    });
  assert.ok(
    users.length >= 2,
    `Nur ${users.length} Seite(n) beziehen --chart-series-. Hat sich die Schreibweise geändert? `
    + 'Ein Guard über eine leere Menge sichert nichts zu.',
  );

  // 2. Modul je Seite aus der deklarativen Routentabelle.
  const router = read('../public/router.js');
  const moduleOf = new Map();
  for (const m of router.matchAll(/page:\s*'\/pages\/([^']+)'[^}]*?module:\s*'([^']+)'/g)) {
    moduleOf.set(m[1], m[2]);
  }
  // Ein Teil einer Ordnerseite (budget/views/body.ts) gehoert zum Modul ihres Einstiegs.
  const modules = [...new Set(users.map((f) => moduleOf.get(f) ?? moduleOf.get(`${f.split('/')[0]}/index.ts`)).filter(Boolean))];
  assert.ok(
    modules.length >= 1,
    `Keine der Chart-Seiten (${users.join(', ')}) fand ein Modul in router.js - der Guard misst dann nichts.`,
  );

  // 3. Modulton auflösen: --module-<name> zeigt auf eine Familie, die Familie
  //    trägt den Hexwert. Beide Ebenen kommen aus tokens.css.
  const familyOf = new Map();
  for (const m of tokensCss.matchAll(/--module-([\w-]+):\s*var\(--_family-([\w-]+)\)/g)) {
    familyOf.set(m[1], m[2]);
  }
  const valuesOf = (token) => [...tokensCss.matchAll(new RegExp(`${token}:\\s*(#[\\da-fA-F]{6})`, 'g'))].map((x) => x[1]);

  // 4. CIEDE2000 - der Abstand, den ein Auge sieht. Unter 2.3 (Just Noticeable
  //    Difference) sind zwei Farben derselbe Ton, egal was die Hexwerte sagen.
  const JND = 2.3;
  const lab = (value) => {
    const [r, g, b] = value.match(/[\da-f]{2}/gi)
      .map((p) => parseInt(p, 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
    const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  };
  const deltaE = (one, two) => {
    const [L1, a1, b1] = lab(one);
    const [L2, a2, b2] = lab(two);
    const cBar = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
    const g = 0.5 * (1 - Math.sqrt(cBar ** 7 / (cBar ** 7 + 25 ** 7)));
    const [A1, A2] = [a1 * (1 + g), a2 * (1 + g)];
    const [C1, C2] = [Math.hypot(A1, b1), Math.hypot(A2, b2)];
    const angle = (x, y) => (x === 0 && y === 0 ? 0 : ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360);
    const [h1, h2] = [angle(A1, b1), angle(A2, b2)];
    const dL = L2 - L1;
    const dC = C2 - C1;
    let dh = 0;
    if (C1 * C2 !== 0) {
      dh = h2 - h1;
      if (dh > 180) dh -= 360;
      else if (dh < -180) dh += 360;
    }
    const dH = 2 * Math.sqrt(C1 * C2) * Math.sin((dh * Math.PI) / 360);
    const lBar = (L1 + L2) / 2;
    const cBarP = (C1 + C2) / 2;
    let hBar = h1 + h2;
    if (C1 * C2 !== 0 && Math.abs(h1 - h2) > 180) hBar += hBar < 360 ? 360 : -360;
    if (C1 * C2 !== 0) hBar /= 2;
    const rad = (deg) => (deg * Math.PI) / 180;
    const T = 1 - 0.17 * Math.cos(rad(hBar - 30)) + 0.24 * Math.cos(rad(2 * hBar))
      + 0.32 * Math.cos(rad(3 * hBar + 6)) - 0.20 * Math.cos(rad(4 * hBar - 63));
    const sL = 1 + (0.015 * (lBar - 50) ** 2) / Math.sqrt(20 + (lBar - 50) ** 2);
    const sC = 1 + 0.045 * cBarP;
    const sH = 1 + 0.015 * cBarP * T;
    const rT = -Math.sin(rad(60 * Math.exp(-(((hBar - 275) / 25) ** 2))))
      * 2 * Math.sqrt(cBarP ** 7 / (cBarP ** 7 + 25 ** 7));
    return Math.sqrt((dL / sL) ** 2 + (dC / sC) ** 2 + (dH / sH) ** 2 + rT * (dC / sC) * (dH / sH));
  };

  // Selbsttest: die Formel muss zwei gleiche Farben auf 0 und zwei klar
  // verschiedene weit über die Schwelle bringen. Ohne ihn wäre ein deltaE, das
  // immer 0 liefert, ein grüner Guard ohne Zusicherung.
  assert.equal(deltaE('#0F766E', '#0F766E'), 0, 'deltaE misst identische Farben nicht als 0');
  assert.ok(deltaE('#0F766E', '#C2410C') > 20, 'deltaE trennt Teal und Orange nicht');

  let checked = 0;
  for (const mod of modules) {
    const family = familyOf.get(mod);
    assert.ok(family, `--module-${mod} löst in tokens.css auf keinen Familienton auf`);
    const familyValues = valuesOf(`--_family-${family}`);
    assert.ok(familyValues.length >= 2, `--_family-${family} fehlt ein Theme-Wert`);

    for (const [themeIndex, theme] of [[0, 'light'], [1, 'dark']]) {
      for (let i = 1; i <= 7; i++) {
        const series = valuesOf(`--_chart-series-${i}`)[themeIndex];
        assert.ok(series, `--_chart-series-${i} fehlt für Theme ${theme}`);
        const distance = deltaE(series, familyValues[themeIndex]);
        checked++;
        assert.ok(
          distance >= JND,
          `${theme}: --chart-series-${i} (${series}) liegt ${distance.toFixed(1)} von `
          + `--_family-${family} (${familyValues[themeIndex]}) - der Modulton von "${mod}", `
          + `das die Palette selbst zeigt (${users.join(', ')}). Unter ${JND} sieht das Auge `
          + 'denselben Ton: ein Segment behauptet dann die Zugehörigkeit zum umgebenden Chrome. '
          + 'Serie verschieben, nicht die Schwelle.',
        );
      }
    }
  }
  assert.ok(checked >= 14, `Nur ${checked} Paare gemessen - erwartet werden 7 Serien x 2 Themes je Modul.`);
});

test('die Trendkurve beschriftet Skala und Zeitraum - IM Bild', () => {
  // Die Zusage ist dieselbe geblieben, ihr Ort nicht. Hier stand die Pruefung
  // auf `budget-stats__axis-max` und `__axis-x`, also auf Beschriftung
  // AUSSERHALB des SVG. Die lag dort, weil `preserveAspectRatio="none"` jeden
  // Text im Bild verzerrt haette - und genau diese Kausalitaet war verkehrt
  // herum: ohne feste Raender gibt es keinen Platz fuer eine Achse im Bild.
  // Draussen verschiebt sie sich gegen ihre eigenen Gitterlinien, sobald das
  // Diagramm skaliert (gemessen: 600x180-viewBox auf 720x216 gestreckt).
  //
  // Seit der Extraktion nach `utils/chart.js` bringt die geteilte Geometrie
  // ihren linken Gutter mit. Geprueft wird deshalb: die Achse kommt aus der
  // geteilten Quelle, und das Streckungs-Attribut ist weg.
  assert.match(stats, /chartGridMarkup\(0, axis\.max,/, 'die Werteachse kommt aus der geteilten Geometrie');
  // Seit C4 (Re-Critique 2026-09-27) auf runder Skala: Gitter und Kurve lesen
  // DIESELBE gerundete Obergrenze, sonst stuende die Kurve neben ihrer Achse.
  // Seit R18 auf der ruhigen Skala (drei Linien, `calmAxis`) - weiter EINE Obergrenze fuer beide.
  assert.match(stats, /const axis = calmAxis\(max\);/);
  // Seit R17 mit der Geometrie der Flaeche (mobil hoeher): Raster und Kurve teilen auch sie.
  assert.match(stats, /chartY\(v, 0, axis\.max, geo\)/);
  assert.match(stats, /chartGridMarkup\(0, axis\.max, [^;]*, geo, axis\.steps\)/);
  assert.match(stats, /chartXLabelsMarkup\(/, 'die Zeitachse kommt aus der geteilten Geometrie');
  assert.doesNotMatch(stats, /preserveAspectRatio="none"/, 'eine Kurve mit Achse darf nicht gestreckt werden - der Text im Bild verzerrt mit');
  assert.doesNotMatch(stats, /budget-stats__axis-(max|mid|x)/, 'die Achse steht im SVG, nicht als HTML daneben');
});

test('die Trendkurve macht Einzelwerte ohne Zeigegerät ablesbar', () => {
  // Eine Kurve ohne Werte sagt nur "irgendwann war es viel". Der Wert muss im
  // aria-label des Punktes stehen, nicht bloß in einem Hover-Tooltip.
  assert.match(stats, /class="budget-stats__point"/);
  assert.match(stats, /aria-label="\$\{label\}"/);
  assert.match(stats, /statsPointLabel/);
  assert.match(stats, /role="group" aria-label="\$\{t\('budget\.statsPointsLabel'\)\}"/);
  // Ein Tabstopp für die ganze Kurve statt einem pro Tag: Roving-Tabindex.
  assert.match(stats, /tabindex="\$\{i === s\.length - 1 \? '0' : '-1'\}"/);
  const wiring = stats.match(/function wireTrendPoints[\s\S]*?\n\}/);
  assert.ok(wiring, 'wireTrendPoints fehlt');
  for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) {
    assert.match(wiring[0], new RegExp(key), `Tastaturnavigation ohne ${key}`);
  }
  // Zeigen und Fokus führen beide zur selben Anzeige (Maus, Touch, Tastatur).
  assert.match(wiring[0], /addEventListener\('focusin'/);
  assert.match(wiring[0], /addEventListener\('pointerover'/);
});

test('die Datenreihen-Farben tragen ≥3:1 gegen den Seitengrund (WCAG 1.4.11)', () => {
  const hex = (value) => value.match(/[\da-f]{2}/gi).map((p) => parseInt(p, 16));
  const luminance = ([r, g, b]) => {
    const channel = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  };
  const contrast = (a, b) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  // Erste Definition = Light, alle weiteren = die beiden Dark-Blöcke.
  const backgrounds = [...tokensCss.matchAll(/--_neutral-100:\s*(#[\da-fA-F]{6})/g)].map((m) => m[1]);
  assert.ok(backgrounds.length >= 2, 'Hintergrund-Token für beide Themes erwartet');

  const seriesFor = (themeIndex) => {
    const values = [];
    for (let i = 1; i <= 7; i++) {
      const all = [...tokensCss.matchAll(new RegExp(`--_chart-series-${i}:\\s*(#[\\da-fA-F]{6})`, 'g'))].map((m) => m[1]);
      assert.ok(all[themeIndex], `--_chart-series-${i} fehlt für Theme ${themeIndex}`);
      values.push(all[themeIndex]);
    }
    return values;
  };

  for (const [themeIndex, theme] of [[0, 'light'], [1, 'dark']]) {
    const bg = hex(backgrounds[themeIndex]);
    seriesFor(themeIndex).forEach((color, i) => {
      const ratio = contrast(hex(color), bg);
      assert.ok(ratio >= 3, `${theme}: --chart-series-${i + 1} (${color}) nur ${ratio.toFixed(2)}:1 gegen ${backgrounds[themeIndex]}`);
    });
  }
});

// --------------------------------------------------------
// Hard Constraints: keine Literale
// --------------------------------------------------------

test('keine hartkodierten Anzeigetexte in den Budget-Views', () => {
  assert.doesNotMatch(budget, /Loan repayment:/);
  assert.doesNotMatch(budget, /'Geschenke & Transfers'/);
  // Das Vergleichswort der Trendzeile gehört in den Locale-Key, nicht ins Template.
  assert.doesNotMatch(budget, /\}\s*vs\.\s*\$\{prevLabel\}/);
  assert.match(budget, /t\('budget\.trendDelta'/);
});

// --------------------------------------------------------
// Geteilte Bausteine des Moduls (Critique 2026-07-30, P0)
//
// Diese Guards sind bewusst als REGEL über alle Dateien des Moduls formuliert,
// nicht als Allowlist einzelner Selektoren: eine Allowlist deckt N Dateien ab,
// aber nicht die Regel - genau daran sind hier fünf Kartenbauarten und drei
// Währungsformatierer vorbeigewachsen.
// --------------------------------------------------------

// Jede Page-Datei, die unter /budget rendert. Neue Untertabs kommen hierher.
const BUDGET_PAGES = [
  ['budget.js', budget],
  ['budget-stats.js', stats],
  ['budget-plans.js', plans],
  ['subscriptions.js', subscriptions],
  ['split-expenses.js', splitExpenses],
];

// Die Stylesheets, in denen die Bauteile dieses Moduls stehen. panel.css ist
// KEIN Budget-Stylesheet, aber .metric-card und .segmented wohnen dort - waere
// es nicht in der Liste, waeren die Guards darunter genau fuer die Datei blind,
// in der der Baustein steht.
const AUDITED_STYLESHEETS = [
  ['budget.css', budgetCss],
  ['panel.css', panelCss],
  ['subscriptions.css', subscriptionsCss],
  ['split-expenses.css', splitCss],
];

// Der Schnitt stand hier als lokale Funktion und in test-frontend-audit.js als
// `.replace().replace()`-Kette OHNE Fixpunkt - zwei Fassungen desselben
// Gedankens, von denen genau eine richtig war. Er hat jetzt ein Zuhause; die
// Begruendung (warum ein einzelner Durchlauf ein `<!--` stehen laesst und
// warum die Schleife den Aufruf direkt umschliessen muss) steht dort.

// Guards, die auf Markup- oder Selektor-Muster prüfen, müssen an Kommentaren
// vorbeisehen: sonst schlägt jede Erklärung an, die das verbotene Muster nennt -
// und der Weg aus dem roten Test wäre, die Begründung zu löschen.
// Auch die Muster untereinander koennen sich gegenseitig freilegen (ein Blockkommentar
// verdeckt einen HTML-Kommentar), darum laeuft auch die Kombination bis zum Fixpunkt.
const withoutComments = (src) => {
  let out = src;
  let previous;
  do {
    previous = out;
    out = out.replace(/\/\*[\s\S]*?\*\//g, '');
    out = withoutHtmlComments(out);
    out = out.replace(/^\s*\/\/.*$/gm, '');
  } while (out !== previous);
  return out;
};

// Jede Seite, die ein Betragsfeld rendert - nicht nur das Budget-Modul. Eine
// Waehrung gibt es auch ausserhalb von Budget (Hauspflege rechnet Tages- und
// Stundensaetze ab, das Inventar fuehrt Kaufpreise, der Einkauf Preise).
const inventory = pageSource('inventory');
const transferDialog = budgetPartSource('dialogs/transfer.ts');
const MONEY_INPUT_PAGES = [...BUDGET_PAGES, ['housekeeping.js', housekeeping], ['inventory.js', inventory],
  ['dialogs/transfer.ts', transferDialog]];

/** Alle .js- und .ts-Dateien unter public/, ohne vendor - die ganze App, keine Liste. */
function publicSources() {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(new URL(dir, import.meta.url), { withFileTypes: true })) {
      if (entry.name === 'vendor') continue;
      const rel = `${dir}${entry.name}`;
      if (entry.isDirectory()) walk(`${rel}/`);
      else if (/\.(js|ts)$/.test(entry.name)) out.push([rel.replace('../public/', ''), read(rel)]);
    }
  };
  walk('../public/');
  return out;
}

// Critique R23 P1 (D1): Chrome liest "1.200" in einem `type="number"`-Feld
// unter de als 1,2 und speichert still ein Tausendstel des Gemeinten;
// "1.234,56" lehnt es ab. Geld nimmt deshalb nur noch der eine Baustein an
// (utils/amount-field.js: Textfeld + amountInputProblem). Die Regel, nicht die
// Liste: ein Zahlenfeld ist ein Geldfeld, sobald es einen Geld-Helfer ruft
// oder sein Name es sagt (Betrag, Preis, Saldo, Rahmen, Satz, Zuschlag).
// Prozentsaetze, Kurse und Zaehler (lm-fixed-rate, lm-exchange-rate) sind
// keine Geldbetraege und bleiben Zahlenfelder, ebenso die "Menge" einer
// Erinnerung (reminder-custom-amount: drei Tage vorher).
const MONEY_FIELD_NAME = /(?:id|name)="(?![^"]*reminder)[^"]*(?:amount|price|balance|budget|credit-limit|principal|daily_rate|hourly_rate|extras)[^"]*"/;
const MONEY_HELPER = /amount(?:Placeholder|Step|Min|FieldValue|ToInput)\(|currency/i;

test('kein Geldfeld ist ein type="number" (D1)', () => {
  const funde = [];
  for (const [file, src] of publicSources()) {
    for (const input of withoutComments(src).match(/<input[^>]*>/g) || []) {
      if (!/type="number"/.test(input)) continue;
      if (MONEY_FIELD_NAME.test(input) || MONEY_HELPER.test(input)) funde.push(`${file}: ${input.replace(/\s+/g, ' ').slice(0, 140)}`);
    }
  }
  assert.deepEqual(funde, [], `Geldbetrag als type="number" - amountInputAttrs() aus utils/amount-field.js nutzen:\n${funde.join('\n')}`);
});

test('jedes Betragsfeld ist der D1-Baustein: Textfeld, Grund am Feld, Wert ueber parseAmountInput', () => {
  const field = read('../public/utils/amount-field.js');
  assert.match(field, /type="text" inputmode="decimal"/, 'der Baustein ist ein Textfeld mit Dezimaltastatur');
  assert.match(field, /amountToInput\(/, 'der Bestand in der Schreibweise der Region');
  for (const [file, src] of MONEY_INPUT_PAGES) {
    const clean = withoutComments(src);
    if (!/amountInputAttrs\(/.test(clean)) continue;
    assert.match(clean, /amountFieldError\(/, `${file}: Betragsfeld ohne benannten Grund im Speicherpfad`);
    assert.match(clean, /parseAmountInput\(/, `${file}: Betragsfeld ohne parseAmountInput - Number()/parseFloat() liest "12,50" nicht`);
    // Kein Betragsfeld wird mehr mit Number()/parseFloat() gelesen.
    for (const id of clean.matchAll(/id="([^"$]+)"\$\{amountInputAttrs\(/g)) {
      assert.doesNotMatch(clean, new RegExp(`(?:Number|parseFloat)\\(panel\\.querySelector\\('#${id[1]}'\\)`),
        `${file}: #${id[1]} wird als Zahl gelesen statt ueber parseAmountInput`);
    }
  }
});

test('Geldbeträge gehen als Punkt-Dezimalstring an den Server', () => {
  // Der Server nimmt nur /^-?\d+(\.\d+)?$/ entgegen, die Eingabefelder der
  // geteilten Ausgaben sind Textfelder und folgen der Region - in de, cs oder
  // pl trennt ein Komma. Ohne Umschrift stimmt die Client-Prüfung zu und der
  // Server lehnt danach ab, mit einem Fehler, der auf kein Feld zeigt.
  const src = withoutComments(splitExpenses);
  assert.match(src, /toAmountDecimalString[^\n]*from '\/utils\/money\.js'/, 'die Umschrift kommt aus utils/money.js');
  assert.match(src, /decimalString\s*=\s*toAmountDecimalString/, 'die Umschrift fehlt');
  // Jeder Payload-Betrag läuft durch die Umschrift: FormData liefert den
  // Rohwert des Textfeldes, nicht den normalisierten.
  const posted = src.match(/data\.amount\s*=\s*[^\n;]+/g) || [];
  assert.ok(posted.length >= 2, 'Ausgabe und Zahlung müssen den Betrag umschreiben');
  for (const line of posted) {
    assert.match(line, /decimalString\(/, `Betrag ohne Umschrift an den Server: ${line}`);
  }

  // Die Umschrift muss die Ziffern des eingestellten Zahlensystems kennen, nicht
  // nur das ASCII-Komma: unter fa oder ar-EG zeigt der Platzhalter "۰٫۰۰" bzw.
  // "٠٫٠٠", und wer das abtippt, schickt Zeichen, die Number() nicht kennt.
  const impl = withoutComments(money).match(/export function toDecimalString[\s\S]*?\n\}/);
  assert.ok(impl, 'toDecimalString fehlt in utils/money.js');
  assert.match(impl[0], /getNumberFormat\(/, 'die Ziffern müssen aus Intl kommen, nicht aus einer Tabelle');
  // Gruppierung wird abgewiesen, nicht aufgelöst: in de-DE heisst "1.000"
  // tausend, als Dezimalzahl aber eins. Wer das still deutet, liegt bei Geld im
  // Zweifel um den Faktor tausend daneben.
  assert.doesNotMatch(impl[0], /replace\([^)]*groupSep/, 'Gruppierung darf nicht still entfernt werden');
  assert.match(impl[0], /return ''/, 'ein gruppierter Betrag muss abgewiesen werden');
});

test('die Rasterpruefung haengt an der Dezimalschreibweise, nicht an einer Toleranz', () => {
  // Keine feste Toleranz gegen Float-Ungenauigkeit: 131072.02 * 100 ergibt
  // 13107201.999999998, liegt also knapp zwei Milliardstel daneben. Gezaehlt
  // werden die Stellen am TEXT (amountInputProblem).
  const clean = withoutComments(money);
  assert.doesNotMatch(clean, /1e-9/, 'Rasterprüfung darf nicht an einer festen Toleranz hängen');
  assert.doesNotMatch(clean, /Math\.round\([^)]*10 \*\* /, 'Rasterprüfung über die Dezimaldarstellung, nicht über skalierte Floats');
});

test('ein unangetasteter Bestandsbetrag bleibt speicherbar', () => {
  // Unter der alten Oberfläche mit fester Schrittweite 0,01 konnten Beträge
  // entstehen, die nicht ins Raster ihrer Währung passen. Eine unbedingte
  // Prüfung sperrte an solchen Einträgen auch das Ändern von Titel oder Notiz.
  // Jede Pruefung an einem bearbeitbaren Eintrag reicht deshalb den
  // gespeicherten Wert durch (`original`). Der Einkauf fehlt bewusst: er
  // speichert ganze Cent, ein Bestand neben dem Raster kann dort nicht entstehen.
  let calls = 0;
  for (const [file, src] of MONEY_INPUT_PAGES) {
    const clean = withoutComments(src);
    for (const call of clean.match(/(?<!function )(?:amountFieldError|rejectAmount)\([^;]*?\}\)/g) || []) {
      calls += 1;
      assert.match(call, /\boriginal\b/, `${file}: Prüfung ohne Bestandsschutz: ${call.replace(/\s+/g, ' ').slice(0, 110)}`);
    }
  }
  assert.ok(calls >= 12, `erwartet mindestens 12 Prüfungen, gefunden ${calls}`);
});

test('das inaktive Tarif-Feld ist von der Formularprüfung ausgenommen', () => {
  // Ein per `hidden` verstecktes Feld nimmt weiter an der Browser-Prüfung teil.
  // Ein liegengebliebener Tagessatz von 12,5 blockierte unter JPY damit das
  // Speichern, ohne dass etwas zu sehen war - der Knopf tat schlicht nichts.
  const clean = withoutComments(housekeeping);
  const fn = clean.match(/function updateRateFields\(\)[\s\S]*?\n  \}/);
  assert.ok(fn, 'updateRateFields nicht gefunden');
  assert.match(fn[0], /\.disabled = /, 'das inaktive Feld muss disabled werden, nicht nur versteckt');
  assert.match(clean, /\n  updateRateFields\(\);/, 'updateRateFields muss beim Öffnen einmal laufen');
});

test('nur der Trenner der Region wird zum Dezimalpunkt', () => {
  // Unter en-US gruppiert das Komma Tausender. Würde es pauschal zum Punkt,
  // machte "1,000" die Zahl 1 - ein Anteil, der um den Faktor tausend
  // danebenliegt, ohne dass irgendwo ein Fehler erscheint.
  const impl = withoutComments(money).match(/export function toDecimalString[\s\S]*?\n\}/)[0];
  assert.doesNotMatch(impl, /char === ','/, "das ASCII-Komma darf nicht pauschal als Dezimaltrenner gelten");
  assert.match(impl, /char === decimalSep/, 'der Trenner der Region fehlt');
  // Gruppierung wird abgewiesen, nicht gedeutet: "1.000" heisst in de-DE
  // tausend, als Dezimalzahl aber eins. Beide Lesarten sind vertretbar, und die
  // falsche liegt bei Geld um den Faktor tausend daneben.
  assert.match(impl, /groupSep/, 'die Gruppierung muss erkannt werden');
  assert.match(impl, /\\\\d\{3\}/, 'erkannt wird das Muster (drei Ziffern), nicht das blosse Zeichen');

  // Die Gruppierungspruefung steht ZWISCHEN den beiden Umschrift-Schritten, und
  // sie hat auf beiden Seiten eine Kante:
  //   - davor sieht `\d` (ASCII) die oestlichen Ziffern hinter dem Trenner nicht,
  //     ar-EG "٢٬٠٠٠" kaeme unerkannt durch (gemessen: als "2٬000", woraus eine
  //     Mengenangabe die 2 las);
  //   - danach ist der Dezimaltrenner schon ein Punkt, und in de-DE IST der Punkt
  //     das Gruppierungszeichen - "1,000" (also eins) floege raus.
  // Beide Faelle sind in test-shopping-ux.js verhaltensgetrieben gepinnt; hier
  // steht die Reihenfolge selbst, weil ein Textguard sie zeigt und ein
  // Verhaltenstest nur ihre Folgen.
  const ziffernSchritt = impl.search(/digits\.get\(char\)/);
  const gruppenSchritt = impl.search(/groupSep &&/);
  const trennerSchritt = impl.search(/char === decimalSep/);
  assert.ok(ziffernSchritt >= 0 && gruppenSchritt >= 0 && trennerSchritt >= 0,
    'die drei Schritte von toDecimalString sind nicht mehr erkennbar');
  assert.ok(ziffernSchritt < gruppenSchritt,
    'die Ziffern muessen VOR der Gruppierungspruefung nach ASCII - sonst sieht `\\d` sie nicht');
  assert.ok(gruppenSchritt < trennerSchritt,
    'die Gruppierung muss VOR dem Ersetzen des Dezimaltrenners geprueft werden - sonst ist der Trenner in de-DE ununterscheidbar vom Gruppierungszeichen');
});

test('keine Seite schreibt einen Dezimaltrenner von Hand um', () => {
  // Der Einkauf speichert Preise als ganze Cent (#1003) und brauchte dafuer
  // zwei Umrechnungen. Als sie in pages/shopping.js standen, war die eine ein
  // `replace(',', '.')`: unter en-US wird "1,000" damit zur Zahl 1, unter ar/fa
  // kaeme eine Eingabe in oestlichen Ziffern ueberhaupt nicht an. Die Regel
  // dafuer steht schon in toDecimalString - eine zweite Fassung daneben ist
  // genau die Dopplung, gegen die dieses Modul angelegt wurde.
  const clean = withoutComments(money);
  assert.match(clean, /export function centsToAmountInput/, 'centsToAmountInput fehlt in utils/money.js');
  assert.match(clean, /export function amountInputToCents/, 'amountInputToCents fehlt in utils/money.js');

  const rein = clean.match(/export function amountInputToCents[\s\S]*?\n\}/)[0];
  assert.match(rein, /toAmountDecimalString\(/, 'die Eingabe muss durch die gemeinsame Betrags-Umschrift laufen');
  const amountNormalizer = withoutComments(money).match(/export function toAmountDecimalString[\s\S]*?\n\}/)[0];
  assert.match(amountNormalizer, /toDecimalString\(/, 'die Betrags-Umschrift erhaelt die Ziffern- und Gruppierungspruefung');

  // Ohne useGrouping:false schriebe das Feld "1.234,56" - und genau das weist
  // toDecimalString beim naechsten Speichern ab. Der Wert kaeme also nicht
  // wieder herein, den das Feld selbst gezeigt hat.
  // Die Schreibweise selbst steht in amountToInput (Dezimalbetrag -> Feld);
  // centsToAmountInput rechnet nur vorher um und darf keine zweite Fassung der
  // Formatoptionen daneben fuehren.
  const raus = clean.match(/export function centsToAmountInput[\s\S]*?\n\}/)[0];
  assert.match(raus, /amountToInput\(/, 'centsToAmountInput muss ueber amountToInput laufen');
  assert.doesNotMatch(raus, /getNumberFormat\(/, 'centsToAmountInput formatiert wieder selbst');
  const feld = clean.match(/export function amountToInput[\s\S]*?\n\}/)[0];
  assert.match(feld, /useGrouping:\s*false/, 'der Ausgabewert darf nicht gruppiert sein');

  // Der Einkauf: Preis und Menge misst sein Verhalten unter mehreren Regionen -
  // der Preis im Artikel-Dialog test:shopping-page (gruppiert, oestliche Ziffern),
  // die Mengenangabe test:shopping-ux an parseShoppingQuantity.

  // Dasselbe fuer das Skalieren einer Zutatenmenge (utils/scale-quantity.js, bis
  // R24 in pages/meals.js - seitdem rechnen Rezept und Mahlzeit damit): es LIEST eine
  // Zahl und SCHREIBT sie wieder, und beide Richtungen haengen an der Region. Die
  // Ausgabe schaute sich den Trenner vorher aus der Eingabe ab (`useComma`) - eine
  // aus Mealie gespiegelte "1.5" blieb damit auch in einer deutschen Oberflaeche
  // eine "1.5". Verhalten in test-meals.js.
  const rezept = withoutComments(read('../public/utils/scale-quantity.js'));
  const skalieren = rezept.match(/function scaleQuantityText[\s\S]*?\n\}/);
  assert.ok(skalieren, 'scaleQuantityText nicht gefunden');
  assert.match(skalieren[0], /toDecimalString\(/,
    'die gelesene Menge muss durch dieselbe Umschrift laufen');
  assert.doesNotMatch(skalieren[0], /useComma/,
    'der Trenner der Ausgabe darf nicht aus der Eingabe abgeschaut werden - getNumberFormat nutzen');
  assert.match(rezept, /function formatScaledQuantity[\s\S]*?toStoredNumber\(/,
    'die skalierte Menge muss ueber toStoredNumber geschrieben werden');

  // toStoredNumber selbst: Trenner aus der Region, Ziffern in ASCII, ohne
  // Gruppierung. Die drei haengen zusammen und stehen deshalb hier beieinander:
  //  - `getNumberFormat` liefert den Trenner der Region (sonst zeigte eine
  //    deutsche Oberflaeche "4.5");
  //  - KEIN `numberingSystem`-Zwang mehr: bis v2.65 stand hier `latn`, weil der
  //    Server nur ASCII lesen konnte und eine Menge in persischen Ziffern aus der
  //    Summierung fiel. Seit er dieselbe Umschrift benutzt (shared/digits.js), ist
  //    der Grund entfallen - und eine skalierte Zeile mischt nicht mehr zwei
  //    Schriften. Gemessen wird das in test-money-utils.js gegen den ECHTEN
  //    parseQuantity statt gegen einen Nachbau seiner Regex;
  //  - ohne `useGrouping: false` schriebe sie einen Wert, den toDecimalString
  //    beim naechsten Skalieren abweist.
  const gespeichert = clean.match(/export function toStoredNumber[\s\S]*?\n\}/);
  assert.ok(gespeichert, 'toStoredNumber fehlt in utils/money.js');
  assert.match(gespeichert[0], /getNumberFormat\(/, 'der Trenner muss aus der Region kommen');
  assert.doesNotMatch(gespeichert[0], /numberingSystem/,
    'der gespeicherte Wert folgt der Region - der Server liest sie inzwischen mit');
  assert.match(gespeichert[0], /useGrouping:\s*false/, 'der gespeicherte Wert darf nicht gruppiert sein');

  // Die Abschneide-Pruefung liegt geteilt in money.js und kennt die Trennzeichen
  // der waehlbaren Regionen. Eine Zeichenklasse „alles ausser Leerraum und
  // Ziffer" war zu breit und traf die Multiplikator-Schreibweise „2x500 g" mit.
  const abbruch = clean.match(/export function breaksOffAtSeparator[\s\S]*?\n\}/);
  assert.ok(abbruch, 'breaksOffAtSeparator fehlt in utils/money.js');
  assert.doesNotMatch(abbruch[0], /\[\^\\s\\d\]/,
    'die Trennzeichen duerfen nicht als „alles ausser Leerraum und Ziffer" geraten werden');
  assert.match(clean, /function numberSeparators[\s\S]*?REGION_CODES/,
    'die Trennzeichen muessen aus den waehlbaren Regionen abgeleitet werden');
  // `\d` waere hier ASCII - genau die Falle, gegen die diese Datei angelegt ist.
  assert.match(abbruch[0], /\\p\{Nd\}/u,
    'die Ziffernpruefung muss Unicode-Ziffern kennen, nicht nur ASCII');
  // Der Einkauf ("2x500 g", Gruppierung, oestliche Ziffern) steht als Verhalten in test:shopping-ux.
  for (const [datei, quelle] of [['meals.js', rezept]]) {
    assert.match(quelle, /breaksOffAtSeparator\(/,
      `pages/${datei} muss die geteilte Abschneide-Pruefung nutzen`);
    assert.doesNotMatch(quelle, /\[\^\\s\\d\]\\d/,
      `pages/${datei} hat wieder eine eigene, zu breite Trennerpruefung`);
  }

  // Und die Regel gilt fuer JEDE Seite, nicht fuer die drei, die bisher aufgefallen
  // sind: weder `replace(',', '.')` noch `replace(/,/g, '.')`. Genau das Auslassen
  // einer bekannten Fundstelle hat die Mengenzeile des Einkaufs offengehalten.
  const seiten = pageSourceFiles();
  assert.ok(seiten.length > 10, `zu wenige Seiten gefunden (${seiten.length})`);
  for (const datei of seiten) {
    assert.doesNotMatch(
      withoutComments(read(`../public/pages/${datei}`)),
      /\.replace\(\s*(?:'[,.]'|"[,.]"|\/[,.]\/[a-z]*)\s*,\s*(?:'[,.]'|"[,.]")\s*\)/,
      `pages/${datei} schreibt einen Trenner von Hand um - toDecimalString aus utils/money.js nutzen`,
    );
  }
});

test('ein Abo darf null kosten', () => {
  // Gratis-Tarife sind ein gültiger Bestand: validatePayload weist erst
  // amount < 0 ab, das Schema prüft CHECK(amount >= 0). Eine Untergrenze aus
  // der kleinsten Währungseinheit sperrte das Speichern eines 0-Abos.
  const clean = withoutComments(subscriptions);
  const check = clean.match(/amountFieldError\(amountInput,[\s\S]*?\}\);/);
  assert.ok(check, 'Abo-Betragsprüfung nicht gefunden');
  assert.match(check[0], /sign: 'nonNegative'/, 'Abo-Preis braucht die Untergrenze null');
});

test('gespeicherte Beträge werden beim Öffnen nicht gerundet', () => {
  // toFixed() auf die Nachkommastellen der Währung schrieb einen Finanzwert
  // still um: 12,50 in einem JPY-Darlehen wurde zu "13", und das nächste
  // Speichern hätte den Betrag dauerhaft auf den gerundeten Wert gesetzt.
  assert.doesNotMatch(
    withoutComments(budget),
    /\.toFixed\(currencyFractionDigits\(/,
    'budget.js: Bestandsbetrag wird beim Rendern gerundet - amountStep fängt off-grid-Werte ab',
  );
});

// R21 S9b (Critique a4): "Bearbeiten zeigt 200 statt 200,00". Seit R23 (D1)
// nimmt jedes Betragsfeld seinen Bestand ueber amountInputAttrs -> amountToInput:
// in den Stellen der Waehrung, nur mit Nullen aufgefuellt (test:money-utils).
test('Betragsfelder zeigen den Bestand in den Stellen der Waehrung (200,00 statt 200)', () => {
  const felder = [
    // Seit Budget PR 2c als lit-Zwilling amountAttrs (utils/amount-attrs.ts), derselbe Bestand.
    ['budget.js', budget, 'bm-amount', /amountAttrs\(entryCurrency, absAmount\)/], // #2302: Waehrung des Kontos
    ['budget.js', budget, 'cb-amount', /\$\{amountAttrs\(currency, absAmount\)\}/],
    ['budget-plans.js', plans, 'plan-amount', /amountAttrs\(view\.ctx\.currency, value\)/],
  ];
  for (const [file, src, id, value] of felder) {
    const field = withoutComments(src).match(new RegExp(`<input[^>]*id="${id}"[^>]*>`));
    assert.ok(field, `${file}: #${id} nicht gefunden`);
    assert.match(field[0], value, `${file}: #${id} zeigt den Bestand nicht ueber den Baustein`);
  }
  // Seit R24 (G4-Budget-P1-1) bauen Darlehen und Umbuchung den Betrag ueber
  // amountFieldHtml - derselbe Baustein mit dem Zeichen der Waehrung im Feld,
  // der Bestand laeuft dort durch amountInputAttrs.
  assert.match(withoutComments(budget), /amountFieldHtml\(\{ id: 'lm-amount', currency: loanCurrency, value: loan \? loan\.total_amount : '' \}\)/);
  assert.match(withoutComments(subscriptions), /amountFieldHtml\(\{ id: 'subscription-amount', currency: formCurrency, value: subscription\?\.amount \?\? ''/);
  assert.match(withoutComments(transferDialog), /amountFieldHtml\(\{ id: 'bt-amount', currency: sourceCurrency, value: transfer \? Math\.abs\(transfer\.amount\) : '' \}\)/);
  assert.match(read('../public/utils/amount-field.js'), /id="\$\{esc\(id\)\}"[^>]*\$\{amountInputAttrs\(currency, value\)\}/);
  const raten = [...withoutComments(housekeeping).matchAll(/<input name="(daily_rate|hourly_rate|extras)"[^>]*>/g)];
  assert.ok(raten.length >= 4, `Raten der Haushaltshilfe nicht gefunden (${raten.length})`);
  // Die Haushaltshilfe zeichnet mit lit-html: `amountAttrs()` ist der Zwilling von
  // amountInputAttrs (Paritaetstest in test-housekeeping-ui.js).
  for (const [field, name] of raten) assert.match(field, /\$\{amountAttrs\(state\.currency, /, `housekeeping: ${name} ohne amountAttrs`);
});

// R21 S9b (Critique a4): am Ende der Metazeile stand das Wiederkehr-Zeichen
// bei 390px allein in Zeile 3 (Krankenversicherung). Chrome bricht vor jedem
// atomaren Inline-Element, auch nach einem geschuetzten Leerzeichen - die
// Zeichen stehen deshalb am Datum, in der ersten Zeile.
test('Buchungszeile: Wiederkehr- und Belegzeichen stehen am Datum, nicht am Zeilenende', () => {
  const meta = withoutComments(budget).match(/<div class="list-row__meta budget-entry__meta">([^<]*)<\/div>/);
  assert.ok(meta, 'Metazeile der Buchung nicht gefunden');
  assert.match(meta[1], /^\$\{date\}\$\{upcomingMark\}\$\{recurTag\}\$\{receiptMark\}\$\{categoryMetaText\}/,
    `die Zeichen folgen dem Datum: ${meta[1]}`);
});

test('wählbare Währungen ziehen das Betragsfeld nach', () => {
  // Ein Formular, in dem die Währung gewählt werden kann, muss das Betragsfeld
  // beim Wechsel nachziehen - sonst behält es den Platzhalter der vorherigen
  // Währung, der der Auswahl direkt daneben widerspricht. Die Stellen prueft
  // das Speichern gegen die NEUE Waehrung (amountFieldError).
  for (const [file, src] of [['budget.js', budget], ['subscriptions.js', subscriptions], ['dialogs/transfer.ts', transferDialog], ['split-expenses.js', splitExpenses]]) {
    assert.match(
      withoutComments(src),
      /setAmountCurrency\(|setAmountUnit\(|amountPlaceholder\(/,
      `${file}: Währungswechsel im Formular ohne Nachziehen des Betragsfeldes`,
    );
  }
});

test('Geldbeträge laufen über den Modul-Formatierer, nicht über eigene', () => {
  // Drei eigene Formatierer bedeuteten vier Vorzeichenkonventionen: dieselbe
  // Zahl konnte in zwei Untertabs verschieden geschrieben sein. Bei Geld ist
  // das kein Stilproblem, sondern ein Vertrauensproblem.
  for (const [file, src] of BUDGET_PAGES) {
    assert.doesNotMatch(
      src,
      /getNumberFormat\(\{[^}]*style:\s*'currency'/,
      `${file}: Währungsformat gehört in utils/money.js, nicht in die Page`,
    );
  }
  assert.match(money, /export function formatSignedAmount/);
  assert.match(money, /export function formatMoney/);
});

test('jede Rolle des Geld-Vokabulars ist in money.js dokumentiert und behandelt', () => {
  // Das Vokabular ist der eigentliche Baustein: wer einen neuen Betrag rendert,
  // wählt eine Rolle statt eine fünfte Schreibweise zu erfinden.
  const roles = money.match(/export const MONEY_ROLES = \[([^\]]*)\]/);
  assert.ok(roles, 'MONEY_ROLES fehlt in utils/money.js');
  for (const role of ['flow', 'total', 'balance', 'plain']) {
    assert.ok(roles[1].includes(`'${role}'`), `Rolle '${role}' fehlt in MONEY_ROLES`);
    assert.ok(
      new RegExp(`\\|\\s*\`${role}\``).test(money),
      `Rolle '${role}' ist in der Rollentabelle von money.js nicht dokumentiert`,
    );
  }
  // Nur diese vier Rollen dürfen aufgerufen werden.
  for (const [file, src] of BUDGET_PAGES) {
    for (const call of src.matchAll(/formatSignedAmount\([^)]*role:\s*'([a-z]+)'/g)) {
      assert.ok(roles[1].includes(`'${call[1]}'`), `${file}: unbekannte Geld-Rolle '${call[1]}'`);
    }
    for (const call of src.matchAll(/amountByRole\([^,]+,\s*'([a-z]+)'/g)) {
      assert.ok(roles[1].includes(`'${call[1]}'`), `${file}: unbekannte Geld-Rolle '${call[1]}'`);
    }
  }
});

test('es gibt genau eine Kennzahlkarte im Modul', () => {
  // Fünf Bauarten hießen fünfmal neu lernen, wo die Zahl steht. Wer eine neue
  // Kennzahl zeigt, nimmt .metric-card - oder dieser Guard schlägt an.
  for (const [file, css] of AUDITED_STYLESHEETS) {
    for (const match of css.matchAll(/^\.([a-z-]*summary-card[a-z_-]*)/gm)) {
      assert.ok(
        match[1].startsWith('metric-card'),
        `${file}: .${match[1]} ist eine zweite Kennzahlkarte - .metric-card ist der Baustein`,
      );
    }
  }
  for (const [file, src] of BUDGET_PAGES) {
    for (const match of src.matchAll(/class="([^"]*summary-card[^"]*)"/g)) {
      assert.ok(
        /metric-card/.test(match[1]),
        `${file}: Kennzahlkarte "${match[1]}" nutzt nicht .metric-card`,
      );
    }
  }
});

test('Arbeitsflächen des Moduls sind opak, Glass bleibt den Overlays', () => {
  // budget.css begründet die Regel an .metric-card. Sie galt nur dort,
  // während subscriptions.css und split-expenses.css im selben Modul Glass auf
  // Karten, Panels und sogar auf einem Eingabefeld setzten.
  // Overlay-Rollen tragen ihr Rollenwort im Selektor; alles andere ist
  // Arbeitsfläche. Neue Arbeitsflächen fallen damit automatisch durch.
  const OVERLAY_ROLES = /modal|dialog|popover|overlay|picker-panel|form__section|tooltip|menu/;
  for (const [file, css] of AUDITED_STYLESHEETS) {
    // eachRule: a `([^{}]+)\{([^}]*)\}` scan swallows the first rule of every block, and
    // since phase 4 (D1) every sheet is one `@layer legacy {}` block.
    for (const rule of eachRule(css)) {
      const selector = rule.selector.trim();
      if (!/--glass-bg-card|--glass-shadow/.test(rule.body)) continue;
      assert.match(
        selector,
        OVERLAY_ROLES,
        `${file}: "${selector}" ist eine Arbeitsfläche und darf kein Glass tragen`,
      );
    }
  }
});

test('kein Kontrast im Modul hängt an der Datenlage', () => {
  // Das Abo-Monogramm zog Schrift UND Fläche aus derselben Markenfarbe. Damit
  // war das Kontrastverhältnis reine Datenlage: gemessen 10 AA-Verstöße über 7
  // Marken im Seed, bis hinunter auf 1.83:1, und kein Nutzer konnte das umgehen.
  // Dieselbe Mechanik saß unbemerkt in der Konto-Kachel (--account-accent).
  //
  // REGEL: Datenfarben (die per style="--x:…" aus dem JS kommen, im Gegensatz zu
  // den Tokens aus tokens.css) dürfen in einer Fläche nicht gleichzeitig
  // Vordergrund und Hintergrund stellen. Eine von beiden Seiten muss aus einem
  // Token kommen, sonst ist das Verhältnis nicht garantierbar.
  const DATA_COLORS = new Set(
    BUDGET_PAGES.flatMap(([, src]) =>
      [...src.matchAll(/style="[^"]*?(--[a-z][a-z0-9-]*)\s*:/g)].map((m) => m[1])),
  );
  assert.ok(DATA_COLORS.size > 0, 'keine Datenfarben gefunden - der Guard misst nichts');

  const varsIn = (decls) => [...decls.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)].map((m) => m[1]);
  for (const [file, css] of AUDITED_STYLESHEETS) {
    for (const { selector, body } of eachRule(css)) {
      const fg = [...body.matchAll(/(?:^|;)\s*color\s*:([^;]*)/g)].map((m) => m[1]).join(' ');
      const bg = [...body.matchAll(/(?:^|;)\s*background(?:-color)?\s*:([^;]*)/g)].map((m) => m[1]).join(' ');
      if (!fg.trim() || !bg.trim()) continue;
      const shared = varsIn(fg).filter((v) => DATA_COLORS.has(v) && varsIn(bg).includes(v));
      assert.equal(
        shared.length, 0,
        `${file}: "${selector.trim()}" zieht ${shared.join(', ')} `
        + 'für Schrift UND Fläche - der Kontrast hängt damit an den Nutzerdaten',
      );
    }
  }
});

test('eingebettete Untertabs bringen kein eigenes Seiten-Chrome mit', () => {
  // Ein eigener Seiten-Gradient im Sub-Page-Wrapper lief als getönte
  // Vollbreiten-Bahn innerhalb der Budget-Seite und brach an deren Container-
  // Kante ab. Fläche und Rand gehören dem Panel.
  for (const [file, css, selector] of [
    ['subscriptions.css', subscriptionsCss, '.budget-page .subscriptions-page'],
    ['split-expenses.css', splitCss, '.budget-page .split-page'],
  ]) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rule = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(rule, `${file}: ${selector}-Override fehlt`);
    assert.match(rule[1], /background:\s*none/, `${file}: ${selector} muss den eigenen Gradient ablegen`);
    assert.match(rule[1], /padding-block:\s*0/, `${file}: ${selector} muss den eigenen Rand ablegen`);
  }
});

test('Panel-Fläche und Kopfleiste sind geteilt, nicht pro Tab gebaut', () => {
  // Drei Padding-Werte und drei Scroll-Achsen über sieben Tabs waren drei
  // Gelegenheiten, die Fläche unterschiedlich zu bauen.
  const panel = budgetCss.match(/\n\.budget-tab-panel\s*\{([^}]*)\}/);
  assert.ok(panel, '.budget-tab-panel fehlt in budget.css');
  assert.match(panel[1], /overflow-y:\s*auto/);
  assert.match(panel[1], /padding-block-start:\s*var\(--space/);

  assert.ok(/\n\.panel-head\s*\{/.test(panelCss), '.panel-head fehlt in panel.css');
  assert.ok(/\n\.panel-head__title\s*\{/.test(panelCss), '.panel-head__title fehlt');

  // Kein Tab setzt Scroll-Achse oder Panel-Padding noch selbst. Ausnahmen sind
  // benannte Modifier (--budget hält seine eigene innere Scroll-Region).
  const ALLOWED_PANEL_OVERRIDES = /budget-tab-panel--budget/;
  for (const rule of budgetCss.matchAll(/(\.budget-tab-panel--[a-z-]+)(?:[^{}]*)\{([^}]*)\}/g)) {
    if (!/overflow-y|padding-block-start|padding-top/.test(rule[2])) continue;
    assert.match(
      rule[1],
      ALLOWED_PANEL_OVERRIDES,
      `${rule[1]} setzt Scroll-Achse oder Padding selbst - beides gehört .budget-tab-panel`,
    );
  }
});

test('die Übersicht hat EINEN Scrollport, und die Liste ist keiner (#904, Critique 2026-09-25)', () => {
  // Zwei Fassungen desselben Defekts. #904: das Panel clippte, und die
  // Listensektion kollabierte neben dem inhaltshohen Kategorie-Chart - die
  // Liste war auf kurzen Viewports unerreichbar. Die Antwort damals war eine
  // 280px-Untergrenze für einen INNEREN Listen-Scroller; gemessen bei
  // 1440x900 wurde daraus ein Guckloch von 220px für 1494px Buchungen, 3
  // Zeilen sichtbar, und zwei Scroller ineinander (Panel + Liste). Jetzt
  // scrollt nur das Panel, und die Liste wächst mit ihrem Inhalt - damit ist
  // sie auf jedem Viewport erreichbar, ohne Untergrenze.
  //
  // Geprüft wird jede Regel, deren SUBJEKT (letzter Compound) das Element
  // trifft, in JEDEM At-Block - eine Container- oder Höhen-Query wäre der
  // wahrscheinlichste Rückweg für den inneren Scroller.
  const subjectIs = (selector, cls) => selector.split(',').some((einzel) => {
    const compounds = einzel.trim().split(/[\s>+~]+/).filter(Boolean);
    return compounds.length > 0 && new RegExp(`${cls.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}(?![\\w-])`).test(compounds[compounds.length - 1]);
  });
  const overflowDecls = (body) => [...body.matchAll(/(?:^|;)\s*(overflow(?:-y|-block)?)\s*:\s*([^;]+)/g)];

  let panelSeen = false;
  let listSeen = false;
  for (const { selector, body, at } of eachRule(budgetCss)) {
    if (subjectIs(selector, '.budget-tab-panel--budget')) {
      panelSeen = true;
      for (const [, prop, value] of overflowDecls(body)) {
        assert.ok(
          !/\b(?:hidden|clip)\b/.test(value),
          `"${selector.trim()}" clippt das Budget-Panel (${prop}: ${value.trim()}) - es ist `
          + 'der EINE Scrollport der Übersicht, seine Scroll-Achse muss offen bleiben (#904)',
        );
      }
    }
    for (const cls of ['.budget-list', '.budget-list-section']) {
      if (!subjectIs(selector, cls)) continue;
      if (cls === '.budget-list') listSeen = true;
      const where = at.length ? ` in ${at.join(' / ')}` : '';
      for (const [, prop, value] of overflowDecls(body)) {
        assert.ok(
          !/\b(?:auto|scroll)\b/.test(value),
          `"${selector.trim()}"${where} macht die Liste wieder zum Scroller (${prop}: ${value.trim()}) - `
          + 'das war das 220px-Guckloch neben einem zweiten Scroller (Critique 2026-09-25)',
        );
      }
      assert.doesNotMatch(
        body,
        /(?:^|;)\s*(?:min-height|max-height|height|flex)\s*:/,
        `"${selector.trim()}"${where} gibt der Liste eine feste Höhe oder ein Scrollfenster - `
        + 'sie wächst mit ihrem Inhalt, das Panel scrollt',
      );
    }
  }
  assert.ok(panelSeen, '.budget-tab-panel--budget fehlt in budget.css');
  assert.ok(listSeen, '.budget-list fehlt in budget.css');
  // Die Rolle „ich bin der Scrollport meiner Seite" trägt nur noch das Panel -
  // eine Liste mit der Rolle bekäme den Nachlauf, obwohl sie nicht scrollt.
  assert.doesNotMatch(budget, /class="budget-list page-scrollport"/);
  assert.match(budget, /class="budget-list" id="budget-list"/);
});

test('die Übersicht wird ab 960px Container zweispaltig: Buchungen links, Bilanz sticky rechts', () => {
  // Vorher lag rechts der 720px-Bahn 436px (1440) bzw. 276px (1280) leere
  // Fläche, während die Liste im Guckloch scrollte. Container- statt Viewport-
  // Query: die Sidebar zieht ~220px ab.
  const grid = [...eachRule(budgetCss)].find(({ selector, body, at }) => selector.trim() === '.budget-overview'
    && /display:\s*grid/.test(body)
    && at.some((a) => /@container\s+budget-page\s*\(\s*min-width:\s*\d+px\s*\)/.test(a)));
  assert.ok(grid, '.budget-overview wird unter @container budget-page (min-width) nicht zum Raster');
  assert.match(grid.body, /grid-template-columns:[^;]*var\(--page-measure[^;]*var\(--budget-rail-max\)/,
    'links das Lesemass, rechts die Seitenleiste bis --budget-rail-max');
  const width = Number(grid.at.join(' ').match(/min-width:\s*(\d+)px/)[1]);
  assert.ok(width >= 900 && width <= 1100, `Schwelle ${width}px: neben ~640px Liste muss die Seitenleiste Platz haben`);

  // Sticky NUR über die Klasse, die budget.js setzt, solange die Leiste in den
  // Scrollport passt - eine höhere angeheftete Leiste zeigte ihr Ende erst am
  // Listenende.
  for (const { selector, body } of eachRule(budgetCss)) {
    if (!/position:\s*sticky/.test(body) || !/budget-overview__aside/.test(selector)) continue;
    assert.match(selector, /budget-overview__aside--pinned/, `"${selector.trim()}" heftet die Leiste ohne Passprüfung an`);
  }
  assert.ok([...eachRule(budgetCss)].some(({ selector, body }) => /\.budget-overview__aside--pinned/.test(selector) && /position:\s*sticky/.test(body)),
    'die angeheftete Seitenleiste ist nicht sticky');
  const fit = budget.match(/function watchAsideFit\(panel\) \{[\s\S]*?\n\}/);
  assert.ok(fit, 'watchAsideFit fehlt');
  assert.match(fit[0], /new ResizeObserver/);
  assert.match(fit[0], /classList\.toggle\('budget-overview__aside--pinned', aside\.offsetHeight <= panel\.clientHeight\)/);
  assert.match(fit[0], /_asideFit\?\.disconnect\(\)/, 'der alte Beobachter wird beim Neuzeichnen nicht getrennt');
  assert.match(budget, /watchAsideFit\(body\.querySelector\('\.budget-tab-panel--budget'\)\)/);

  // Die Seitenleiste steht im Markup VOR der Liste: einspaltig bleibt die Lese-
  // und Tab-Reihenfolge Bilanz -> Kategorien -> Buchungen.
  const aside = budget.indexOf('<div class="budget-overview__aside">');
  const list = budget.indexOf('<div class="budget-list-section">');
  assert.ok(aside > 0 && list > aside, 'Seitenleiste muss im Markup vor der Liste stehen');
});

// Critique R16 (2026-10-05): der Kopf endete am Lesemass (Knopf bei x=972),
// waehrend sechs von sieben Reitern bis zur Bahn liefen (1248 bei 1280, 1376
// bei 1440); der Plan stand als einziger auf 720px, die Darlehen fuehrten vier
// Kanten, und das Nettovermoegen stand als 232px-Kachel allein in seiner Zeile.
test('Kopf und alle Reiter enden an der Bahn: Kopfmass, Plan, Darlehen und Konten', () => {
  const rules = [...eachRule(budgetCss)];
  const rule = (sel, pred = () => true) => rules.find(({ selector, at }) => selector.trim() === sel && pred(at));
  const wide = (at) => at.some((a) => /@container\s+budget-page\s*\(\s*min-width:\s*960px\s*\)/.test(a));
  const flat = (at) => at.length === 0;

  // Die Bahn steht an der Seite, damit Kopf UND Koerper sie lesen.
  const page = rule('.budget-page', (at) => flat(at) && true);
  const lanes = rules.filter(({ selector, body }) => selector.trim() === '.budget-page' && /--budget-lane:/.test(body));
  assert.equal(lanes.length, 1, 'die Bahn (--budget-lane) steht genau einmal, an .budget-page');
  assert.ok(page);
  assert.doesNotMatch(rule('#budget-body', flat)?.body ?? '', /--budget-lane:/, 'nicht mehr am Koerper - dort las sie der Kopf nicht');
  assert.match(rule('.budget-page > .page-toolbar', flat)?.body ?? '', /--page-measure:\s*var\(--budget-lane\)/,
    'der Kopf endet an der Bahn, in jedem Reiter an derselben Stelle');

  // Plan: Kategorien links, Sparziel in der Seitenleiste.
  const columns = /grid-template-columns:[^;]*var\(--page-measure[^;]*var\(--budget-rail-max\)/;
  assert.match(rule('.budget-tab-panel--plan > .budget-plan', wide)?.body ?? '', /max-width:\s*var\(--budget-lane\)/,
    'der Plan nimmt ab 960px die Bahn statt des Lesemasses');
  const plan = rule('#budget-plan-body', wide);
  assert.match(plan?.body ?? '', columns, 'dieselben Spaltenmasse wie die Uebersicht');
  assert.match(plan?.body ?? '', /grid-auto-flow:\s*row dense/, 'die Liste rueckt NEBEN das Sparziel, das im Markup vor ihr steht');
  assert.match(rule('#budget-plan-body > .budget-plan-savings', wide)?.body ?? '', /grid-column:\s*2/);
  assert.match(rule('#budget-plan-body > .budget-plan__section', wide)?.body ?? '', /grid-column:\s*1/);

  // Darlehen und Konten (R24, E2): EINE Spalte auf dem Lesemass, die Kennzahl
  // als Kurzzeile oben - keine Seitenspalte mehr, keine Zweispalten-Regel.
  for (const sel of ['.budget-loans', '.budget-accounts']) {
    assert.equal(rule(sel, wide), undefined, `${sel}: keine Zweispalte ab 960px mehr`);
    assert.match(rule(sel, flat)?.body ?? '', /max-inline-size:\s*var\(--page-measure, var\(--layout-reading\)\)/, `${sel}: auf dem Lesemass`);
  }
  assert.equal(rule('.budget-loans > .metric-grid', wide), undefined);
  assert.equal(rule('.budget-accounts > .metric-grid', wide), undefined);
  // EIN Traeger, flache Zeilen (Sonde 7): die Liste traegt Flaeche und Radius,
  // das Konto keine; getrennt wird ueber `> * + *`, nie ueber `gap`.
  const list = rule('.budget-accounts__list', flat);
  assert.match(list?.body ?? '', /flex-direction:\s*column/);
  assert.match(list?.body ?? '', /background:\s*var\(--color-surface\)/);
  assert.match(list?.body ?? '', /overflow:\s*hidden/);
  assert.doesNotMatch(list?.body ?? '', /\bgap\s*:|grid-template-columns/, 'keine gap-getrennte Kartenspalte, kein Raster');
  assert.match(rule('.budget-accounts__list > * + *', flat)?.body ?? '', /border-top:\s*1px solid var\(--color-border-subtle\)/);
  assert.doesNotMatch(rule('.budget-account', flat)?.body ?? '', /background|box-shadow|border-radius/, 'die Zeile ist flaechenlos');
  assert.ok(!rules.some(({ selector, at }) => selector.trim() === '.budget-accounts__list' && at.some((a) => /@media/.test(a))),
    'keine Fensterabfrage mehr an der Kontenliste - zwei 325px-Karten brachen die Namen mitten im Wort');
});

test('R24 E2 (vorher E14): das Nettovermoegen ist EINE Kurzzeile ueber den Konten, keine Leistenkarte', () => {
  const zuvor = { accounts: budgetUi.state.accounts, netWorth: budgetUi.state.netWorth, show: budgetUi.state.accountsShowArchived };
  try {
    budgetUi.state.accounts = [{ id: 1, name: 'Giro', type: 'checking', current_balance: 100, starting_balance: 0, archived: 0 }];
    budgetUi.state.netWorth = 100;
    const html = budgetUi.renderAccountsPage();
    const wrap = html.indexOf('<div class="budget-accounts">');
    const glance = html.indexOf('budget-glance--everywhere');
    const list = html.indexOf('<div class="budget-accounts__list">');
    assert.ok(wrap > 0 && glance > wrap && list > glance, 'Huelle > Kurzzeile > Kontenliste');
    assert.equal(html.match(/class="budget-glance__value /g)?.length, 1, 'EINE Zahl');
    assert.doesNotMatch(html, /class="metric-card|metric-grid--rail/, 'keine Leistenkarte mehr');
    const fn = budget.slice(budget.indexOf('function renderAccountsPage()'), budget.indexOf('function wireAccountsPage()'));
    assert.equal(fn.match(/<div class="budget-accounts">/g)?.length, 2, 'beide Zweige (leer und gefuellt) fuehren die Huelle');
    assert.equal(fn.match(/\$\{foreign\(glance\)\}/g)?.length, 2, 'und beide die Kurzzeile');
  } finally {
    Object.assign(budgetUi.state, { accounts: zuvor.accounts, netWorth: zuvor.netWorth, accountsShowArchived: zuvor.show });
  }
});

test('alle Tabs teilen EINE Bahn: gleiche linke Kante, gleiches Mass, der Plan nicht zentriert', () => {
  // Drei Bahnen vorher: Übersicht 720 links, Plan 640 ZENTRIERT, Rest 1156.
  const lane = [...eachRule(budgetCss)].find(({ selector, at }) => selector.trim() === '.budget-tab-panel > *' && at.length === 0);
  assert.ok(lane, '.budget-tab-panel > * setzt kein gemeinsames Mass');
  assert.match(lane.body, /max-width:\s*var\(--budget-lane\)/);
  assert.match(budgetCss, /--budget-lane:\s*calc\(var\(--page-measure[^;]*var\(--budget-rail-max\)\)/,
    'die Bahn ist Lesemass + Abstand + Seitenleiste - genau die Breite der Zweispalte');
  for (const { selector, body } of eachRule(budgetCss)) {
    if (!/budget-tab-panel/.test(selector)) continue;
    assert.doesNotMatch(body, /margin-inline:\s*auto|margin:\s*[^;]*\bauto\b/,
      `"${selector.trim()}" zentriert ein Panel - jeder Tab beginnt an der Kante von Kopf und Tabs`);
    if (/^\.budget-tab-panel(?:--[\w-]+)?$/.test(selector.trim())) {
      assert.doesNotMatch(body, /max-width/,
        `"${selector.trim()}" kappt den Scrollport selbst - das Mass gehört an seine Kinder`);
    }
  }
});

test('„Nur Ausgaben" steht in der Kopfzeile der Bilanz und trifft voll', () => {
  // Vorher eigene 40px-Zeile rechtsbündig über der Seite, 312px neben der Bahn,
  // Treffhöhe 28px.
  const head = budget.match(/<div class="budget-summary-head">[\s\S]*?<\/div>/);
  assert.ok(head, '.budget-summary-head fehlt');
  // Der Titel nennt einen Zukunftsmonat eine Prognose (Critique 2026-09-25) -
  // es bleibt EIN h2 an derselben Stelle.
  assert.match(head[0], /<h2 class="u-section-title" id="budget-summary-title">\$\{t\(forecast \? 'budget\.summaryTitleForecast' : 'budget\.summaryTitle'\)\}<\/h2>/);
  assert.match(head[0], /id="budget-expenses-only"/);
  assert.doesNotMatch(budget, /budget-summary-bar/);
  assert.doesNotMatch(budgetCss, /\.budget-summary-bar\b/);
  // R22 (D9, D8): der geteilte Chip `--sm` - 40px am Zeiger wie die 40px-
  // Werkzeugzeile des Journals daneben, 48px am Finger. Die eigene 32px-Pille
  // (12px Schrift, Treffflaeche per ::before) ist weg.
  assert.match(head[0], /<button class="filter-chip filter-chip--sm budget-expenses-toggle\$\{expensesOnly \? ' filter-chip--active' : ''\}"/);
  assert.ok(![...eachRule(budgetCss)].some(({ selector }) => /\.budget-expenses-toggle(?:::before|--active)/.test(selector)), 'keine eigene Pillenform mehr');
  const own = [...eachRule(budgetCss)].find(({ selector }) => selector.trim() === '.budget-expenses-toggle');
  assert.doesNotMatch(own?.body ?? '', /min-height|padding|font-size|border/, 'Hoehe und Form kommen vom Chip');
  const row = [...eachRule(budgetCss)].find(({ selector }) => selector.trim() === '.budget-summary-head');
  assert.match(row.body, /min-height:\s*var\(--target-base\)/, 'die Kopfzeile muss die Treffflaeche fassen');
  assert.match(row.body, /max-width:\s*var\(--page-measure/, 'der Umschalter endet an der Bahn');
});

test('Abschnittstitel aller Budget-Panels sind h2 in EINEM Stil', () => {
  // Vorher: „Nach Kategorie" 20px/600, daneben 12px-Versal als EINZIGER Titel
  // (Konten, Darlehen), der Plan sprang von h1 auf ein 16px-h3.
  for (const [file, src, cls] of [
    ['budget.js', budget, 'budget-chart-section__title'],
    ['budget.js', budget, 'budget-list-header__title'],
    ['budget.js', budget, 'panel-head__title'],
    ['budget-stats.js', stats, 'budget-chart-section__title'],
    ['budget-plans.js', plans, 'budget-plan__section-title'],
  ]) {
    const tags = [...src.matchAll(new RegExp(`<(\\w+)\\b[^>]*class="[^"]*\\b${cls}\\b`, 'g'))].map((m) => m[1]);
    assert.ok(tags.length > 0, `${file}: .${cls} nicht gefunden`);
    for (const tag of tags) assert.equal(tag, 'h2', `${file}: .${cls} ist ein <${tag}>, kein <h2>`);
  }
  assert.doesNotMatch(plans, /<h3\b/, 'budget-plans.js: <h3> direkt unter dem <h1> der Seite');
  const typography = read('../public/styles/typography.css');
  const blockOf = (sel) => [...eachRule(typography)].find(({ selector }) => selector.split(',').map((x) => x.trim()).includes(sel));
  const section = blockOf('.u-section-title');
  assert.ok(section.selector.split(',').map((x) => x.trim()).includes('.panel-head__title'),
    '.panel-head__title gehört zur Bereichs-Überschrift, nicht zum Versal-Label');
  // Anker des Versal-Blocks ist der Gruppenkopf der Kategorieliste: das
  // Kennzahl-Label steht seit R18 in Satzschreibung (panel.css) und nicht mehr dort.
  const eyebrow = blockOf('.budget-chart-block__title');
  assert.equal(blockOf('.metric-card__label'), undefined, 'das Kennzahl-Label ist kein Versal-Mikro-Label mehr');
  assert.ok(!eyebrow.selector.split(',').map((x) => x.trim()).includes('.panel-head__title'),
    '.panel-head__title steht noch im Versal-Block');
});

test('Trendpfeile sind Icons, keine Textglyphen', () => {
  // Die Pfeil-Entscheidung wohnt seit Block 2 in der geteilten Trend-API
  // (utils/metric-card.js) - budget.js formatiert nur noch den Text.
  const metricCard = read('../public/utils/metric-card.js');
  assert.doesNotMatch(budget, /'▲'/);
  assert.doesNotMatch(budget, /'▼'/);
  assert.doesNotMatch(metricCard, /'▲'/);
  assert.doesNotMatch(metricCard, /'▼'/);
  assert.match(metricCard, /trending-up/);
  assert.match(metricCard, /trending-down/);
  // Seit Budget PR 2c zeichnet die Seite die Trendzeile als Vorlage (format.ts
  // trendTemplate), Pfeil und Valenz aus metric-card.js.
  assert.match(withoutCommentsKeepingLines(budget), /trendTemplate\(\{/);
  assert.match(budgetPartSource('format.ts'), /data-lucide="\$\{trendIcon\(delta\)\}"/);
});

test('Konto-Farben kommen aus Tokens und tragen sprechende Labels', () => {
  const palette = budget.match(/const ACCOUNT_COLORS = \[[\s\S]*?\];/);
  assert.ok(palette, 'ACCOUNT_COLORS fehlt');
  assert.doesNotMatch(palette[0], /#[0-9a-fA-F]{6}/, 'Hex-Literale gehören in tokens.css');
  assert.match(palette[0], /nameKey: 'budget\.color/);
  // Screenreader lasen vorher den Hexcode vor.
  assert.match(budget, /t\(c\.nameKey\)/);
});

test('kein toter Toast-Typ: nur gestylte Varianten werden verwendet', () => {
  const styled = new Set(['success', 'danger', 'warning', 'default']);
  for (const [file, src] of [['budget.js', budget], ['budget-stats.js', stats], ['budget-plans.js', plans], ['subscriptions.js', subscriptions]]) {
    for (const match of src.matchAll(/showToast\([^)]*?,\s*'([a-z]+)'/g)) {
      assert.ok(styled.has(match[1]), `${file}: showToast-Typ '${match[1]}' hat keine Styles`);
    }
  }
});

// --------------------------------------------------------
// Saldo entdramatisieren bei reinem Ausgaben-Tracking (#504)
// --------------------------------------------------------

test('Saldo wird neutral, wenn keine Einnahmen erfasst sind', () => {
  // Ohne Einnahmen ist balance = -Ausgaben eine Tautologie; die rote Zahl liest
  // sich fälschlich als „im Minus". Bedingung: income === 0 && balance < 0.
  assert.match(budget, /const balanceNeutral = s\.income === 0 && s\.balance < 0;/);
  assert.match(budget, /balanceNeutral[\s\S]{0,80}metric-card--balance-neutral/);
  // Echte Einnahmen behalten die Farbsemantik (grün Überschuss / rot Mehrausgabe).
  assert.match(budget, /metric-card--balance-positive/);
  assert.match(budget, /metric-card--balance-negative/);
});

test('der Saldo-Trend entfällt im neutralen Ausgaben-Fall', () => {
  // Ein farbiger Trendpfeil unter der bewusst neutralisierten Zahl wäre widersprüchlich
  // und ohne echten Saldo ohne Aussage.
  assert.match(budget, /p && !balanceNeutral \? renderTrend\(s\.balance/);
});

test('die neutrale Saldo-Farbe kommt aus einem Token, nicht als Literal', () => {
  const rule = panelCss.match(/\.metric-card--balance-neutral[^\n]*\{[^}]*\}/);
  assert.ok(rule, '.metric-card--balance-neutral fehlt in panel.css');
  assert.match(rule[0], /var\(--color-text-primary\)/);
  assert.doesNotMatch(rule[0], /var\(--color-danger\)|var\(--color-success\)/);
});

// --------------------------------------------------------
// „Nur Ausgaben"-Umschalter (#504)
// --------------------------------------------------------

test('„Nur Ausgaben" reduziert die Zusammenfassung auf die Ausgaben-Karte', () => {
  // Reines Ausgaben-Tracking soll weder einen (neutralen) Saldo noch eine Dauer-Null
  // bei den Einnahmen zeigen - der Umschalter blendet beide Karten aus.
  assert.match(budget, /expensesOnly \? expensesCard : \[incomeCard, expensesCard, balanceCard\]/);
});

test('der „Nur Ausgaben"-Umschalter meldet seinen Zustand als echter Switch', () => {
  assert.match(budget, /id="budget-expenses-only"[\s\S]{0,120}role="switch"/);
  assert.match(budget, /aria-checked="\$\{expensesOnly \? 'true' : 'false'\}"/);
});

test('der „Nur Ausgaben"-Zustand ist client-persistent und geräte-lokal', () => {
  // Reine Anzeige-Präferenz über localStorage (yuvomi-*), kein Server-Roundtrip -
  // Liste, Diagramm und CSV-Export bleiben unberührt.
  assert.match(budget, /const EXPENSES_ONLY_KEY = 'yuvomi-budget-expenses-only';/);
  assert.match(budget, /state\.expensesOnly = localStorage\.getItem\(EXPENSES_ONLY_KEY\) === '1';/);
  assert.match(budget, /localStorage\.setItem\(EXPENSES_ONLY_KEY, state\.expensesOnly \? '1' : '0'\)/);
});

test('die Ausgaben-Karte trägt im „Nur Ausgaben"-Modus die volle Breite', () => {
  // Die Spaltenzahl der geteilten Kennzahl-Zeile kommt seit der Baustein-
  // Extraktion aus --summary-cards; geprüft wird die Invariante (eine Spalte),
  // nicht mehr die grid-template-columns-Schreibweise.
  const rule = panelCss.match(/\.metric-grid--expenses-only[^\n]*\{[^}]*\}/);
  assert.ok(rule, '.metric-grid--expenses-only fehlt in panel.css');
  assert.match(rule[0], /--summary-cards:\s*1/);

  const base = panelCss.match(/\n\.metric-grid\s*\{[^}]*\}/);
  assert.ok(base, '.metric-grid fehlt in panel.css');
  assert.match(base[0], /grid-template-columns:\s*repeat\(var\(--summary-cards[^)]*\)/);
});

test('der „Nur Ausgaben"-Umschalter nutzt Tokens, keine Farbliterale', () => {
  const rule = budgetCss.match(/\.budget-expenses-toggle\s*\{[^}]*\}/);
  assert.ok(rule, '.budget-expenses-toggle fehlt in budget.css');
  assert.doesNotMatch(rule[0], /#[0-9a-fA-F]{3,8}\b/);
});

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
  // Und render() ruft ihn, bevor es zum ersten Mal wartet.
  const enter = budget.match(/export async function render\([\s\S]*?renderBody\(\);/);
  assert.ok(enter);
  const call = enter[0].indexOf('resetSessionFilters(state);');
  assert.ok(call !== -1 && call < enter[0].indexOf('await '), 'render() setzt die Filter nicht zurueck, bevor es wartet');
});

test('der Konto-Drilldown verliert den Fokus nicht', () => {
  assert.match(budget, /_container\.querySelector\('#budget-body'\)\?\.focus\(\)/);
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
    assert.match(budgetUi.budgetChipHtml(), /budget\.catTransport › budget\.subcatFuel/);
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
    const chip = budgetUi.budgetChipHtml();
    assert.equal((chip.match(/budget\.catTransport › budget\.withoutSubcategory/g) ?? []).length, 2, 'Beschriftung und aria-label');
    assert.doesNotMatch(chip, /› ["<]/);
    assert.match(budgetUi.renderEntries(), /budget\.withoutSubcategory/);
  } finally {
    Object.assign(state, previous);
    restoreDom();
  }
});

test('Filter-Delegation haengt einmal am Seitenaufbau, nicht an jedem Body-Render', () => {
  assert.equal([...budget.matchAll(/budgetBody\?\.addEventListener\('click'/g)].length, 1);
  const renderBodyStart = budget.indexOf('function renderBody()');
  const renderBodyEnd = budget.indexOf('\nfunction budgetChipHtml()', renderBodyStart);
  assert.ok(renderBodyStart >= 0 && renderBodyEnd > renderBodyStart);
  assert.doesNotMatch(budget.slice(renderBodyStart, renderBodyEnd), /budgetBody\?\.addEventListener\('click'/);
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

test('Kategoriebalken: der Fokusring liegt innen, und der Zeiger loescht den gedrueckten Zustand nicht', () => {
  const rules = [...eachRule(budgetCss)].map(({ selector, body, at }) => ({ selector: selector.trim(), body, at }));
  // Die Zeilen liegen in einer Karte, die abschneidet: ein Ring nach aussen
  // waere an allen vier Seiten weg (im Browser gemessen, Folge zu #1728).
  const clip = rules.find((r) => r.selector.split(',').some((part) => part.trim() === '.budget-chart-block__rows') && /overflow:\s*hidden/.test(r.body));
  assert.ok(clip, 'die Balkenkarte schneidet nicht mehr ab - dann darf der Ring wieder nach aussen');
  const ring = rules.find((r) => r.selector === 'button.budget-bar-row:focus-visible' && !r.at.length);
  assert.ok(ring, 'Fokusregel der Balken fehlt');
  assert.match(ring.body, /outline-offset:\s*var\(--focus-ring-offset-inset\)/);

  const hover = rules.filter((r) => /\.budget-bar-row\b[^,]*:hover/.test(r.selector) && /background/.test(r.body));
  assert.equal(hover.length, 1, 'genau eine Hover-Flaeche fuer die Balken');
  assert.equal(hover[0].selector, 'button.budget-bar-row:not(.is-category-selected):hover');
  assert.match(hover[0].body, /background:\s*var\(--color-surface-hover\)/);
  // Auf Touch klebt :hover nach dem Tipp - am eben abgewaehlten Balken saehe
  // das aus wie "noch gedrueckt" (Ratchet R18 in test:motion).
  assert.ok(hover[0].at.some((preamble) => /\(hover:\s*hover\)/.test(preamble)), 'die Hover-Flaeche steht unter (hover: hover)');
});

test('das Inline-Kategorie-Overlay ist ein vollwertiger Dialog', () => {
  const overlay = budget.match(/function requestNameInPanel[\s\S]*?\n\}/);
  assert.ok(overlay);
  assert.match(overlay[0], /e\.key === 'Escape'/);
  assert.match(overlay[0], /e\.key !== 'Tab'/, 'Fokus-Trap fehlt');
  assert.match(overlay[0], /opener\?\.isConnected/, 'Fokus kehrt nicht zum Auslöser zurück');
});

test('Berichte und Plan zeigen beim Laden ein Skelett', () => {
  // Berichte laden in Diagrammform (R16): renderSkeletonChart statt der Liste.
  assert.match(stats, /renderSkeletonChart\(/);
  assert.doesNotMatch(stats, /renderSkeletonList/, 'kein Listen-Skelett vor Diagrammen');
  assert.match(plans, /renderSkeletonList/);
});

// --------------------------------------------------------
// Abo-Filterleiste
// --------------------------------------------------------

test('Abo-Filter tragen sichtbare Labels und lassen sich zurücksetzen', () => {
  for (const key of ['filterLabelCategory', 'filterLabelMethod', 'filterLabelStatus', 'filterLabelSort']) {
    assert.match(subscriptions, new RegExp(`subscriptions\\.${key}`), `sichtbares Label ${key} fehlt`);
  }
  assert.match(subscriptions, /function hasActiveFilters/);
  assert.match(subscriptions, /async function resetFilters/);
  // Leere Liste durch Filter ist ein anderer Zustand als "noch keine Abos" -
  // seit R23 der geteilte Leerzustand der Suche mit Begriff und Filtern als Chips.
  const leer = withoutComments(subscriptions).match(/function renderEmpty\(\)[\s\S]*?\n\}/)?.[0] ?? '';
  // Seit PR 2 (lit-html) geht der geteilte Leerzustand als fremdes Markup in die Vorlage.
  assert.match(leer, /if \(hasActiveFilters\(\)\) \{\s*return html`\$\{foreign\(searchEmptyHTML\(\{\s*query: state\.query,\s*filters: activeFilters\(\)/);
});

// --------------------------------------------------------
// i18n
// --------------------------------------------------------

test('alle neuen Keys existieren in jeder Locale', () => {
  const keys = [
    'budget.trendDelta', 'budget.statsRangeLabel', 'budget.statsOtherCategories',
    'budget.statsTrendSummary', 'budget.statsDonutSummary',
    'budget.colorTeal', 'budget.colorBlue', 'budget.colorViolet', 'budget.colorMagenta',
    'budget.colorOrange', 'budget.colorGreen', 'budget.colorOcher',
    'budget.statsPointLabel', 'budget.statsPointsLabel',
    'budget.expensesOnly', 'budget.expensesOnlyHint',
    'subscriptions.resetFilters',
    'subscriptions.filterLabelCategory', 'subscriptions.filterLabelMethod',
    'subscriptions.filterLabelStatus', 'subscriptions.filterLabelSort',
  ];
  const files = readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 23, 'unerwartet wenige Locale-Dateien');
  for (const file of files) {
    const data = JSON.parse(read(`../public/locales/${file}`));
    for (const key of keys) {
      const value = key.split('.').reduce((v, part) => (v != null ? v[part] : undefined), data);
      assert.equal(typeof value, 'string', `${file}: ${key} fehlt`);
      assert.ok(value.trim().length > 0, `${file}: ${key} ist leer`);
    }
  }
});

test('die Platzhalter der neuen Sätze bleiben in jeder Locale erhalten', () => {
  const expected = {
    'budget.trendDelta': ['{{amount}}', '{{month}}'],
    'budget.statsTrendSummary': ['{{periods}}', '{{income}}', '{{expenses}}', '{{peak}}'],
    'budget.statsDonutSummary': ['{{count}}', '{{top}}', '{{pct}}', '{{total}}'],
    'budget.statsPointLabel': ['{{period}}', '{{income}}', '{{expenses}}'],
  };
  const files = readdirSync(new URL('../public/locales/', import.meta.url)).filter((f) => f.endsWith('.json'));
  for (const file of files) {
    const data = JSON.parse(read(`../public/locales/${file}`));
    for (const [key, placeholders] of Object.entries(expected)) {
      const value = key.split('.').reduce((v, part) => v[part], data);
      for (const placeholder of placeholders) {
        assert.ok(value.includes(placeholder), `${file}: ${key} ohne ${placeholder}`);
      }
    }
  }
});

// --------------------------------------------------------
// Wiederholung: Einheit + Anzahl (#636)
// --------------------------------------------------------

test('das Intervall-Feld bietet Einheit und Anzahl, ohne half_year', async () => {
  const start = budget.indexOf('id="bm-recurrence-options"');
  const { budgetIntervalFieldsHtml } = await import('../public/components/budget-recurrence-fields.js');
  const modal = budgetIntervalFieldsHtml('bm');
  // Seit Budget PR 2c stehen die Felder des Serienblocks in `recurrenceFields` (#2411).
  assert.match(budget.slice(start, budget.indexOf('renderDocumentAttachField', start)), /id="bm-recurrence-options"[^>]*>\s*\$\{recurrenceFields\}/);
  const fields = budget.slice(budget.indexOf('const recurrenceFields'), start);
  assert.ok(fields.includes("budgetIntervalFieldsHtml('bm'"), 'das Intervall steht im Serienblock');
  for (const key of ['budget.intervalWeekly', 'budget.intervalMonthly', 'budget.intervalYearly']) {
    assert.ok(modal.includes(key), `${key} fehlt im Intervall-Feld`);
  }
  assert.ok(!budget.includes('intervalHalfYear'), 'half_year ist als Rhythmus abgelöst (monatlich x 6)');
  assert.ok(!budget.includes("'half_year'"), 'kein half_year-Literal mehr im Frontend');
  assert.match(modal, /id="bm-interval-count"[\s\S]*?min="1"[\s\S]*?max="99"/, 'Anzahl-Feld mit Grenzen 1..99');
  assert.ok(modal.includes('id="bm-interval-unit"'), 'Einheitenwort neben der Zahl');
});

test('das Einheitenwort kommt aus der geteilten Quelle, nicht aus einer zweiten Zuordnung', () => {
  // Die Zuordnung Einheit -> Wort lebt in rrule-ui.js. Eine eigene Liste im
  // Budget-Modal wäre beim nächsten Sprachwechsel die Stelle, die zurückbleibt.
  assert.match(budget, /import \{ intervalUnitLabel \} from '\/rrule-ui\.js'/);
  assert.ok(budget.includes('intervalUnitLabel('), 'Label über die geteilte Funktion');
  for (const key of ['rrule.unitWeek', 'rrule.unitMonths', 'rrule.unitYears']) {
    assert.ok(!budget.includes(key), `${key} gehört nicht ins Budget-Modal`);
  }
});

test('die Anzahl reist mit dem Eintrag zum Server', () => {
  assert.ok(budget.includes('recurrence_interval_count: intervalN'), 'Anzahl fehlt im Request-Body');
  assert.match(budget, /Math\.min\(MAX_INTERVAL_COUNT, Math\.max\(1,[^)]*bm-interval-count/, 'Anzahl wird vor dem Senden geklemmt');
});

// --------------------------------------------------------
// Bestätigung vor der Buchung (#637)
// --------------------------------------------------------

test('eine erwartete Buchung ist in der Liste als solche erkennbar und buchbar', () => {
  assert.ok(budget.includes('budget-badge--pending'), 'Marke an der Zeile fehlt');
  assert.ok(budget.includes('budget.pendingBadge'), 'Beschriftung der Marke fehlt');
  assert.match(budget, /data-action="confirm"/, 'Buchen-Aktion fehlt an der Zeile');
  assert.ok(budget.includes('budget-entry--pending'), 'Zeile trägt keinen eigenen Zustand');
  assert.ok(budgetCss.includes('.budget-badge--pending'), 'Marke ohne Stil');
  assert.ok(budgetCss.includes('.budget-entry--pending'), 'Zeilenzustand ohne Stil');
});

test('der Bestätigen-Dialog lässt Betrag und Datum korrigieren', () => {
  const modal = budget.slice(budget.indexOf('async function openConfirmBookingModal'));
  assert.ok(modal.includes('cb-amount'), 'Betragsfeld fehlt');
  assert.ok(modal.includes('cb-date'), 'Datumsfeld fehlt');
  assert.ok(modal.includes('yuvomi-datepicker'), 'Datum über die geteilte Komponente');
  assert.match(modal, /api\.patch\(`\/budget\/\$\{id\}\/confirm`/, 'ruft die Bestätigungs-Route nicht auf');
  assert.ok(modal.includes('rejectAmount('), 'Betrag ohne benannte Prüfung (D1)');
});

test('was noch aussteht, steht unter den Summenkarten', () => {
  // Sonst verschwände das Geld: die Buchung ist in der Liste, aber in keiner
  // Karte, und niemand könnte sagen, um wie viel die Übersicht danebenliegt.
  assert.ok(budget.includes('budget.pendingSummary'), 'Hinweiszeile fehlt');
  assert.ok(budget.includes('budget-pending-note'), 'Hinweiszeile ohne eigene Klasse');
  assert.ok(budgetCss.includes('.budget-pending-note'), 'Hinweiszeile ohne Stil');
});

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

test('das Bearbeiten-Modal bekommt immer einen echten Eintrag, nie einen nachgebauten', () => {
  // loanPaymentToEntry() baut aus einer Rate ein Anzeige-Objekt: Betrag in
  // Darlehenswährung, ohne Konto, ohne Sichtbarkeit, ohne Belege. Als Vorlage zum
  // Bearbeiten schriebe es den Ratenbetrag als Budget-Betrag zurück (bei
  // Fremdwährung um den Kurs daneben) und leerte jedes Feld, das es nicht kennt.
  // Es ist deshalb kein Einstieg ins Modal - der Drilldown liefert den echten.
  const built = budget.slice(budget.indexOf('function loanPaymentToEntry'), budget.indexOf('function renderLoanPaymentEntry'));
  assert.doesNotMatch(built, /openBudgetModal/, 'der Nachbau oeffnet selbst das Modal');

  const handler = budget.slice(budget.indexOf("data-action=\"loan-payment-edit\"]').forEach"));
  const body = handler.slice(0, handler.indexOf('});'));
  assert.doesNotMatch(body, /loanPaymentToEntry/,
    'der Bearbeiten-Knopf oeffnet das Modal mit dem nachgebauten Objekt');
  assert.match(body, /openLoanPaymentEntry/, 'der Bearbeiten-Knopf laedt den Eintrag nicht nach');

  const loader = budget.slice(budget.indexOf('async function openLoanPaymentEntry'));
  const loaderBody = loader.slice(0, loader.indexOf('\nfunction '));
  assert.match(loaderBody, /api\.get\(`\/budget\?loan_id=/, 'der Eintrag kommt nicht aus dem Drilldown');
  assert.match(loaderBody, /loan_payment_id === paymentId/, 'die geladene Zeile wird nicht der Rate zugeordnet');
  assert.match(loaderBody, /openBudgetModal\(\{ mode: 'edit', entry \}\)/, 'das Modal wird nicht mit dem geladenen Eintrag geoeffnet');
});

/**
 * Ein leeres Konto-Feld an einer kontolosen Instanz nimmt der Serie nicht ihr
 * Konto (#973).
 *
 * Das Feld zeigt das Konto DIESER Buchung, der Serien-Dialog gilt aber der
 * ganzen Serie. Genau die Instanzen, denen #973 das Konto vorenthalten hat,
 * hätten es beim Bearbeiten mit `account_id: null` an die Serie weitergereicht
 * und deren Konto gelöscht - reproduziert, bevor die Zeile entstand.
 *
 * EHRLICH ZUM GELTUNGSBEREICH: das hier misst die Schreibweise, nicht die
 * Sache. `public/pages/budget/` hat keine `__test`-Naht, der Sendepfad ist
 * also aus einer Suite nicht aufrufbar. Der Guard hält damit den Fall fest, dass
 * jemand die Zeile entfernt - nicht den, dass jemand sie unwirksam macht. Die
 * Naht ist die richtige Folgearbeit; sie gehört nicht in einen Bugfix.
 */
test('Serien-Speichern reicht ein leeres Konto einer kontolosen Instanz nicht weiter (#973)', () => {
  const start = budget.indexOf("if (scope === 'series')");
  assert.ok(start >= 0, 'der Serien-Zweig muss auffindbar sein');
  const zweig = budget.slice(start, start + 1800);

  assert.match(zweig, /const seriesBody = \{ \.\.\.body \}/,
    'der Serien-Aufruf braucht einen eigenen Body, sonst wirkt jede Korrektur auch auf den Einzel-PUT');
  assert.match(zweig, /seriesBody\.account_id === null && entry\.account_id == null/,
    'ein leeres Feld zählt nur als "Konto entfernen", wenn die Instanz vorher eines trug');
  assert.match(zweig, /delete seriesBody\.account_id/,
    'sonst muss das Feld ungesendet bleiben - weglassen heißt serverseitig "unverändert"');
  // Seit #1546 geht der bereinigte Body eines VORKOMMENS noch durch
  // occurrenceSeriesBody(), das den Rhythmus und Unveraendertes herausnimmt
  // (Test darunter); die erste Buchung durch anchorSeriesBody() (#1035).
  assert.match(zweig, /api\.put\(`\/budget\/\$\{entry\.id\}\/series`, entry\.recurrence_parent_id\s*\?\s*occurrenceSeriesBody\(seriesBody, entry\)\s*:\s*anchorSeriesBody\(seriesBody, entry\)\)/,
    'gesendet wird der bereinigte Body, nicht der ursprüngliche');
});

/**
 * Auch die ERSTE Buchung einer Serie fragt "nur diese oder alle künftigen" (#1035).
 *
 * Seit die Serie eine eigene Definition hat, ist eine Änderung am Anker ohne
 * Rückfrage nur noch eine Einzeländerung - die Serie liesse sich von ihrer
 * ersten Buchung aus nicht mehr ändern, und wer im ersten Monat den Titel
 * korrigiert, fände ihn im zweiten wieder alt. Dieselbe Grenze wie oben: ohne
 * `__test`-Naht misst das die Bedingung im Quelltext, nicht den Klick.
 */
test('Bearbeiten der ersten Buchung einer Serie fragt nach dem Umfang (#1035)', () => {
  const start = budget.indexOf("t('budget.recurringEditSeries')");
  assert.ok(start >= 0, 'der Umfang-Dialog beim Bearbeiten muss auffindbar sein');
  const davor = budget.slice(Math.max(0, start - 1500), start);
  const bedingung = davor.slice(davor.lastIndexOf('} else if ('));
  // Am Anker nur, solange "wiederkehrend" angehakt bleibt: abgewaehlt ist es
  // das Ende der Serie und geht ohne Frage ueber PUT /:id - der Serien-PUT
  // weist is_recurring false seit #1546 ab. Den Klick misst
  // test:budget-series-edit-browser.
  assert.match(bedingung, /entry\.recurrence_parent_id \|\| \(entry\.is_recurring && recurring\)/,
    'der Dialog muss fuer Instanzen UND fuer den Anker (is_recurring) kommen, am Anker nicht beim Beenden');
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

test('Bearbeiten eines Vorkommens zeigt den Wiederholungs-Schalter nicht (#1546)', () => {
  // Das Vorkommen traegt den Rhythmus seiner Serie nicht - ein Schalter "nicht
  // wiederkehrend" waere dort eine falsche Aussage, und nichts, was er sendet,
  // erreicht die Serie noch.
  const idx = budget.indexOf("budgetToggleHtml('bm-recurring'");
  const wrap = budget.slice(budget.lastIndexOf('<div class="form-group"', idx), idx);
  assert.match(wrap, /\?hidden=\$\{Boolean\(isEdit && entry\.recurrence_parent_id\)\}/);
});

// --------------------------------------------------------
// Split-Ausgaben: EINE Neu-Aktion, und sie wohnt im Budget-Kopf
// --------------------------------------------------------

/**
 * Bis zur Critique 2026-09-25 brachte die eingebettete Aufteilung einen eigenen
 * Sekundaerknopf und einen eigenen FAB mit (`add: null` in TAB_CAPS, damit
 * Budgets generische Knoepfe nicht ZUSAETZLICH auftauchten - das waren einmal
 * vier Ausloeser fuer dieselbe Handlung). Der eigene FAB kannte aber die
 * geteilte Regel „wo ein beschrifteter Kopfknopf steht, schwebt keiner"
 * (`.toolbar-new-btn`, layout.css) nicht und schwebte am Desktop ueber
 * „87,50 €". Jetzt gilt dieselbe Grammatik wie auf jedem anderen Tab: der Kopf
 * traegt die Aktion, mobil der FAB des Budgets - und die Unterseite rendert
 * eingebettet KEINEN eigenen Ausloeser mehr. Es bleibt bei genau zwei (Kopf und
 * FAB), die CSS nie gleichzeitig zeigt.
 */
test('Split-Ausgaben legt ueber den Budget-Kopf an, nicht ueber eigene Knoepfe', () => {
  const table = budget.match(/const TAB_CAPS = \{[\s\S]*?\n\};/);
  assert.ok(table, 'TAB_CAPS-Tabelle fehlt');
  assert.match(table[0], /'split-expenses':\s*\{[^}]*add:\s*'splitExpenses\.addExpense'/,
    'die Aufteilung braucht die Neu-Aktion im Kopf wie jeder andere Tab');
  assert.match(withoutComments(budget), /case 'split-expenses':\s*openNewSplitExpense\(\); return;/,
    'Kopfknopf und FAB oeffnen den Ausgaben-Dialog der Unterseite');
  // Im Archiv gibt es keine neue Ausgabe - die Sperre fragt die Unterseite.
  assert.match(budget, /const splitBlocked = caps === TAB_CAPS\['split-expenses'\] && !canAddSplitExpense\(\);/);
  assert.match(budget, /onAddableChange: syncAddAction/, 'ein Archiv-Wechsel muss den Kopf nachziehen');
  // Die Unterseite rendert eingebettet weder Knopf noch FAB.
  const render = splitRender;
  assert.match(render, /const fab = embedded \? nothing :/, 'eingebettet kein eigener #split-fab');
  assert.match(render, /const head = embedded\s*\? html`<h2 class="sr-only">\$\{t\('splitExpenses\.tabLabel'\)\}<\/h2>`/,
    'eingebettet kein eigener Kopf mit Knopf - nur die Gliederungs-Ueberschrift');
});

/**
 * Eingebettet traegt das Panel keinen zweiten Seitentitel („Gemeinsame
 * Ausgaben") und keine Beschreibung mehr unter dem Tab „Aufteilung": EIN
 * Begriff, der Tab-Name. Fuer die Gliederung (Budget > Aufteilung > Gruppe >
 * Abschnitt) bleibt eine sr-only-<h2>, wie an Konten und Darlehen.
 */
test('eingebettete Split-Ausgaben tragen keinen zweiten sichtbaren Titel und kein <h1>', () => {
  const render = withoutComments(splitRender);
  const embeddedHead = render.match(/const head = embedded\s*\?\s*html(`[^`]*`)/)?.[1] ?? '';
  assert.match(embeddedHead, /class="sr-only"/, 'die eingebettete Ueberschrift ist nur fuer die Gliederung da');
  assert.doesNotMatch(embeddedHead, /splitExpenses\.(title|subtitle)|<h1/, 'kein zweiter Seitentitel, keine Beschreibung');
});

/**
 * Mit dem Tab-Titel als <h2> stand der Gruppenname auf derselben Stufe wie der
 * Titel, die Karten darunter auf <h3>. Eingebettet sinkt die Gliederung deshalb
 * eine Stufe: Budget > Split-Ausgaben > Gruppe > Abschnitt (Nachtrag aus dem
 * Review von #1148). Weil der Tag damit wechselt, darf die Optik nicht an ihm
 * haengen - ein Selektor wie `.split-card h3` griffe nur noch ausserhalb des Budgets.
 */
test('eingebettete Split-Ausgaben gliedern Gruppe und Karten eine Stufe tiefer', () => {
  const src = withoutHtmlComments(withoutComments(splitExpenses));
  assert.match(src, /splitState\._embedded = embedded;/,
    'render() muss den Einbettungs-Schalter festhalten, renderMain() bekommt ihn nicht übergeben');
  assert.match(src, /const groupTag = splitState\._embedded \? 'h3' : 'h2'/,
    'der Gruppenname steht eingebettet unter dem <h2>-Tab-Titel, also <h3>');
  assert.match(src, /const sectionTag = splitState\._embedded \? 'h4' : 'h3'/,
    'die Karten stehen eingebettet unter dem Gruppennamen, also <h4>');
  // lit bindet keinen Tag-Namen (Phase 4, 2c): je Stufe eine feste Vorlage, gewaehlt ueber die Variable.
  assert.match(src, /\$\{groupTag === 'h3'\s*\? html`<h3 class="split-group-name">\$\{group\.name\}<\/h3>`\s*: html`<h2 class="split-group-name">\$\{group\.name\}<\/h2>`\}/,
    'der Gruppenname muss über groupTag gerendert werden');
  assert.equal((src.match(/\$\{sectionTitle\(sectionTag, /g) ?? []).length, 6,
    'Salden, die Summen je Person und je Kategorie (#1888, #1941), letzte Ausgaben, wiederkehrende Ausgaben (#1647) und Verlauf müssen über sectionTag gerendert werden');
  assert.match(src, /return tag === 'h4'\s*\? html`<h4 class="split-section-title u-section-title">\$\{text\}<\/h4>`\s*: html`<h3 class="split-section-title u-section-title">\$\{text\}<\/h3>`;/,
    'sectionTitle zeichnet h4 eingebettet, sonst h3');
  // Fest geschriebene Ueberschriften nur im Kopf von render() und in den
  // Vorlagen je Stufe: eingebettet die sr-only-<h2>, eigenstaendig die <h1>.
  const outsideHead = src.replace(/const head = embedded[\s\S]*?<\/header>`;/, '')
    .replace(/\$\{groupTag === 'h3'[\s\S]*?<\/h2>`\}/, '')
    .replace(/return tag === 'h4'[\s\S]*?<\/h3>`;/, '')
    .replace(/\$\{embedded\s*\? html`<h3 class="split-panel-title[\s\S]*?<\/h2>`\}/, '');
  assert.doesNotMatch(outsideHead, /<h[1-6][\s>]/,
    'eine fest geschriebene Überschrift folgt der Einbettung nicht - über eine Tag-Variable rendern');

  const byTag = [];
  for (const file of readdirSync(new URL('../public/styles/', import.meta.url))) {
    if (!file.endsWith('.css')) continue;
    for (const { selector } of eachRule(read(`../public/styles/${file}`))) {
      if (/\.split[\w-]*[^,]*\bh[1-6]\b/.test(selector)) byTag.push(`${file}: ${selector}`);
    }
  }
  assert.deepEqual(byTag, [],
    'Split-Überschriften wechseln mit der Einbettung den Tag - Stile an die Klasse hängen, nicht an h2/h3');
});

/**
 * Löschen einer Gruppe ist unumkehrbar (die Gruppe fällt mitsamt ihrer
 * Ausgaben), Bearbeiten/Archivieren nicht - dieselbe Kapsel für alle drei
 * verwischte den Unterschied (UX-Review). Seit der Critique 2026-09-25 stehen
 * die drei samt „Mitglied hinzufuegen" im Werkzeug-Menue der Gruppe; die Regel
 * bleibt: Loeschen im Gefahrenton, als letzter Eintrag hinter einem Trenner.
 */
test('Gruppe löschen trägt eine andere Gewichtung als bearbeiten/archivieren', () => {
  const menu = splitExpenses.slice(splitExpenses.indexOf('function groupToolsMenu('), splitExpenses.indexOf('function renderMain('));
  assert.match(menu, /item\('split-edit-group', 'pencil', t\('splitExpenses\.editGroup'\)\)/,
    'Bearbeiten bleibt eine gewöhnliche Aktion');
  assert.match(menu, /item\('split-archive-group', 'archive', t\('splitExpenses\.archiveGroup'\)\)/,
    'Archivieren bleibt eine gewöhnliche Aktion');
  assert.match(menu, /popover-menu__separator[\s\S]*item\('split-delete-group', 'trash-2', t\('splitExpenses\.deleteGroup'\), true\)\}\s*<\/div>/,
    'Löschen steht zuletzt, hinter einem Trenner, im Gefahrenton');
  // Sichtbar bleibt die haeufige Handlung, nicht fuenf Knoepfe.
  const main = splitExpenses.slice(splitExpenses.indexOf('function renderMain('), splitExpenses.indexOf('// So viele Namen stehen'));
  // Seit R17/E5 steht "Ausgleichen" in der Salden-Zeile, das Menue im Gruppenkopf.
  assert.match(main, /id="split-settle"/);
  assert.match(main, /<div class="split-header-actions">[\s\S]*?: groupToolsMenu\(\)\}/);
  assert.doesNotMatch(main, /id="split-(edit|archive|delete)-group"/, 'die Gruppenverwaltung steht im Menue, nicht als Icon-Knopfreihe');
});

// --------------------------------------------------------
// Mobil: Inhalt ueber den Falz (Critique 2026-09-25, Schritt 2)
// --------------------------------------------------------

/* DER BUDGETKOPF KLAPPT WIE DER KALENDER GANZ EIN. Mit dem blossen
 * Inline-Schnitt blieb der Titel auf seiner Zeile (Monatsstepper fuellt sie
 * mobil), der Kollaps sparte 14px (170 -> 156). Die Regel steht geteilt in
 * layout.css an `.page-toolbar--period`; ohne die Klasse gilt sie nicht. */
test('Budgetkopf traegt page-toolbar--period: eingeklappt verlaesst der Titel das Bild', () => {
  assert.match(budget, /<div class="page-toolbar[^"]*\bpage-toolbar--period\b[^"]*\bbudget-nav\b[^"]*">/,
    'der Budgetkopf fuehrt den Monat im Center-Slot und muss `page-toolbar--period` tragen');
  const rules = [...eachRule(layoutCss)];
  const title = rules.find((r) => r.selector.trim()
    === '.page-toolbar--period.page-toolbar--capped.is-collapsed > .page-toolbar__title');
  assert(title && /clip-path:\s*inset\(50%\)/.test(title.body) && /position:\s*absolute/.test(title.body),
    'die geteilte Regel muss den eingeklappten Titel aus dem Fluss nehmen und klippen');
  assert(title.at.some((a) => /max-width:\s*1023px/.test(a)), 'nur unterhalb der Desktop-Breite');
  // Keine zweite, kalendereigene Kopie DIESER Regel: der Kalender darf seinen
  // eingeklappten Kopf ordnen (seit R17 rueckt dort der Stepper in Zeile 1),
  // aber Titel und Siegel nimmt allein die geteilte Regel aus dem Bild.
  const calendarCss = read('../public/styles/calendar.css');
  const copies = [...eachRule(calendarCss)].filter((r) => /\.is-collapsed/.test(r.selector)
    && (/\.page-toolbar__title|\.module-seal--head/.test(r.selector) || /clip-path\s*:/.test(r.body)));
  assert.deepEqual(copies.map((r) => r.selector.trim()), [], 'keine zweite, kalendereigene Kopie der Regel');
  // Allowlist statt Denylist (R17 Schritt 8): bis R17 verbot dieser Test JEDE
  // eingeklappte Kalender-Regel. Die Praezisierung oben faengt die alte Kopie,
  // aber nicht denselben Fehler in anderer Schreibweise (`> h1 { display: none }`).
  // Erlaubt ist deshalb nur, was der eingeklappte Kalenderkopf wirklich ordnet:
  // der Center-Slot (Stepper rueckt in Zeile 1) und die Werkzeuge, die ins
  // Ansichtsmenue falten. Jede weitere Regel ist rot, bis sie hier steht.
  // D1 (2026-10-16): dazu das Wort im Pop-up-Knopf der Ansicht - eingeklappt
  // teilt der Knopf die Zeile mit dem Stepper und behaelt nur sein Zeichen.
  // R20 6c: das Wort bleibt eingeklappt stehen, dafuer halbiert der Knopf
  // seinen Innenrand (das Label traegt die Agenda-Spanne bei 390px ungekuerzt).
  // R21: eingeklappt verlassen die Platzhalter des Ansichtsworts den Fluss -
  // ohne Pfeile muss der Knopf keine Breite fuer das laengste Wort halten.
  // R22 (D20): eingeklappt nennt der Stepper den Ort - die Caption „Kalender"
  // ueber dem Zeitraum (zwei Zeilen per Umbruch, das <h1> bleibt geklippt).
  // R22 S10: am Tablet (640-1023px) ordnet der Center-Slot Pfeile, Label und
  // "Heute" in ein Raster, damit die Caption ueber dem Label steht - er stellt
  // sie nur an ihren Platz, nichts faellt weg (test:mobile-chrome).
  const ALLOWED_COLLAPSED = [/> \.page-toolbar__center$/, /\[data-collapse-fold\]/, / \.cal-toolbar__view-menu$/, / \.cal-toolbar__view-menu-sizer$/,
    / \.cal-toolbar__stepper$/, / \.cal-toolbar__place$/, / \.cal-toolbar__stepper > \.cal-toolbar__label$/,
    / \.cal-toolbar__stepper > \.(?:period-stepper__prev|period-stepper__next|cal-toolbar__today)$/];
  const strangers = [...eachRule(calendarCss)]
    .filter((r) => /\.is-collapsed/.test(r.selector))
    .flatMap((r) => r.selector.split(',').map((part) => part.trim()))
    .filter((part) => /\.is-collapsed/.test(part) && !ALLOWED_COLLAPSED.some((re) => re.test(part)));
  assert.deepEqual(strangers, [], 'der eingeklappte Kalenderkopf ordnet nur Center-Slot und gefaltete Werkzeuge');
});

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

test('Kategorie-Diagramm: einspaltig fuehren die drei groessten Ausgaben, die Einnahmen stehen als Summe im Titel', () => {
  const html = budgetUi.renderCategoryBars(kategorien());
  const expensesBlock = html.match(/<section class="budget-chart-block budget-chart-block--expenses[^"]*"/)[0];
  assert.match(expensesBlock, /budget-chart-block--lead/, 'der Ausgaben-Block fuehrt');
  assert.equal((html.match(/budget-bar-row--lead/g) ?? []).length, 3, 'genau drei Zeilen tragen die Markierung');
  const incomeBlock = html.match(/<section class="budget-chart-block budget-chart-block--income[\s\S]*?<\/section>/)[0];
  assert.doesNotMatch(incomeBlock, /budget-bar-row--lead|budget-chart-block--lead/, 'Einnahmen fuellen nicht mehr auf');
  assert.equal((html.match(/class="budget-bar-row[ "]/g) ?? []).length, 6,
    'alle Zeilen bleiben im Markup - die Kuerzung ist eine Darstellung, keine Datenkuerzung');
  // Ohne Ausgaben fuehrt der Einnahmen-Block; ohne Verborgenes kein Knopf.
  const nurEinnahmen = budgetUi.renderCategoryBars([{ category: 'salary', income: 10, expenses: 0, total: 10 }]);
  assert.match(nurEinnahmen, /budget-chart-block--income budget-chart-block--lead/);
  assert.equal(budgetUi.chartHasMore(budgetUi.categoryBlocks(kategorien())), true);
  assert.equal(budgetUi.chartHasMore(budgetUi.categoryBlocks(kategorien().filter((c) => c.expenses && c.category !== 'leisure'))), false,
    'drei Ausgaben ohne Einnahmen: nichts verborgen, kein Knopf');
  assert.equal(budgetUi.CHART_LEAD, 3);

  const rules = [...eachRule(budgetCss)];
  const single = (r) => r.at.some((a) => /@container budget-page \(width < 960px\)/.test(a));
  const hide = rules.find((r) => single(r) && /\.budget-chart-section:not\(\.is-expanded\) \.budget-bar-row:not\(\.budget-bar-row--lead\)/.test(r.selector));
  // Die Statistik baut dieselben Bloecke OHNE Markierung - gekuerzt wird nur
  // in der Uebersicht, sonst verschwaende dort der ganze Vergleich (gemessen
  // bei 390px: „Nach Kategorie" ohne eine einzige Zeile).
  for (const sel of hide.selector.split(',')) {
    assert.match(sel.trim(), /^\.budget-overview /, `"${sel.trim()}" kuerzt auch die Statistik`);
  }
  assert(hide && /display:\s*none/.test(hide.body), 'einspaltig blenden die unmarkierten Zeilen aus');
  assert(/\.budget-chart-section:not\(\.is-expanded\) \.budget-chart-block:not\(\.budget-chart-block--lead\)/.test(hide.selector),
    '... und den Block, der nicht fuehrt');
  const incomeLine = rules.find((r) => single(r) && r.selector.trim() === '.budget-overview .budget-chart-section:not(.is-expanded) .budget-chart-head__income');
  assert(incomeLine && /display:\s*flex/.test(incomeLine.body), 'eingeklappt steht die Einnahmen-Summe unter dem Titel');
  const baseLine = rules.find((r) => r.at.length === 0 && r.selector.trim() === '.budget-chart-head__income');
  assert(baseLine && /display:\s*none/.test(baseLine.body), 'im Zweispalter steht der Block selbst - keine zweite Summe');
  assert(!rules.some((r) => !single(r) && /budget-bar-row--lead\)/.test(r.selector) && /display:\s*none/.test(r.body)),
    'ausserhalb der einspaltigen Lage wird nichts gekuerzt');
});

test('Kategorie-Diagramm: „Alle Kategorien (N)" steht im Kopf und meldet seinen Zustand', () => {
  const rules = [...eachRule(budgetCss)];
  const single = (r) => r.at.some((a) => /@container budget-page \(width < 960px\)/.test(a));
  const base = rules.find((r) => r.at.length === 0 && r.selector.trim() === '.budget-chart-more');
  assert(base && /display:\s*none/.test(base.body), 'im Zweispalter gibt es nichts aufzuklappen');
  const shown = rules.find((r) => single(r) && r.selector.trim() === '.budget-chart-more');
  assert(shown && !/display:\s*none/.test(shown.body), 'einspaltig steht der Knopf da');

  const src = withoutHtmlComments(budget);
  assert.match(src, /\$\{chartHasMore\(chartBlocks\) \? html`\s*<button type="button" class="budget-chart-more" id="budget-chart-more"\s*aria-expanded="\$\{state\.categoriesExpanded \? 'true' : 'false'\}" aria-controls="budget-chart">/,
    'der Knopf erscheint nur, wenn einspaltig etwas verborgen ist, und meldet seinen Zustand');
  const head = src.match(/<div class="budget-chart-head">([\s\S]*?)<p class="sr-only">/);
  assert(head && head[1].includes('id="budget-chart-more"'), 'der Knopf steht in der Titelzeile, nicht als eigene Zeile');
  assert(head[1].includes('chartIncomeLine(chartBlocks)'), 'die Einnahmen-Summe teilt sich die Titelzeile');
});

/* EIN WERKZEUG-MENUE: Kategorien verwalten, CSV und die Gruppierung standen
 * als bis zu drei beschriftete Knoepfe im Listenkopf und brachen mobil um
 * (124px). Jetzt ein Knopf, die Werkzeuge im geteilten popover-menu. */
test('Listenkopf: Kategorien verwalten und CSV stehen in EINEM Menue, nicht als Knoepfe', () => {
  const vorher = { ...budgetUi.state };
  try {
    Object.assign(budgetUi.state, {
      month: '2026-09', budgetMode: 'shared', groupByResponsible: true,
      entries: [{ id: 1, total: -5, responsible_users: [{ id: 3, display_name: 'Linda' }] }],
    });
    const html = budgetUi.listToolsMenuHtml();
    assert.equal((html.match(/popovertarget="budget-list-tools-menu"/g) ?? []).length, 1, 'genau ein Ausloeser');
    // Ohne die Einfachauswahlen fuer Sortierung und Konto (R19, test:budget-ledger-order).
    assert.equal((html.match(/<button\b(?![^>]*role="menuitemradio")/g) ?? []).length, 3, 'Ausloeser + Gruppierung + Kategorien, nichts sonst als Knopf');
    const menu = html.slice(html.indexOf('<div class="popover-menu'));
    assert.match(menu, /role="menu"/);
    assert.match(menu, /id="budget-manage-categories"[\s\S]*budget\.manageCategories/, 'Kategorien verwalten im Menue');
    assert.match(menu, /<a role="menuitem" class="popover-menu__item budget-csv-export" href="\/api\/v1\/budget\/export\?month=2026-09"/,
      'der CSV-Export ist ein Menue-Link auf denselben Endpunkt');
    assert.match(menu, /<button (?=[^>]*role="menuitemcheckbox")(?=[^>]*aria-checked="true")(?=[^>]*id="budget-group-responsible")/,
      'die Gruppierung ist ein Umschalter mit Zustand');
    assert.doesNotMatch(html, /class="btn btn--secondary budget-(manage-categories|csv-export)/,
      'kein beschrifteter Einzelknopf mehr im Listenkopf');

    Object.assign(budgetUi.state, { entries: [] });
    const leer = budgetUi.listToolsMenuHtml();
    assert.doesNotMatch(leer, /budget-csv-export|budget-group-responsible/, 'leerer Monat: kein Export, keine Gruppierung');
  } finally {
    Object.assign(budgetUi.state, vorher);
  }
  const src = withoutHtmlComments(budget);
  assert.match(src, /<div class="budget-list-header__actions">\$\{listToolsMenuHtml\(\)\}<\/div>/,
    'der Listenkopf rendert nur das Menue');
  assert.match(src, /installPopoverMenus\(container\)/, 'Position, Schliessen und Pfeiltasten an der stabilen Wurzel');
});

/* SALDO ALS KOPFWERT, TRENDS WIEDER DA. Unter 640px stand die Saldo-Karte
 * allein in einer vollen Zeile unter zwei halben, und der Vormonatstrend war
 * unter 480px Container ausgeblendet. */
test('Kennzahlen mobil: Saldo als Kopfwert vor Einnahmen/Ausgaben, Trend sichtbar', () => {
  const rules = [...eachRule(budgetCss)];
  const hidden = rules.filter((r) => /\.metric-card__trend\b/.test(r.selector) && /display:\s*none/.test(r.body));
  assert.deepEqual(hidden.map((r) => r.selector), [], 'der Vormonatstrend darf auf keiner Breite ausgeblendet sein');
  const band = rules.find((r) => r.at.some((a) => /max-width:\s*639px/.test(a))
    && r.selector.trim() === '.budget-overview .metric-grid:not(.metric-grid--expenses-only) > .budget-balance-card');
  assert(band, 'keine Kopfwert-Regel fuer die Saldo-Karte unter 640px');
  assert.match(band.body, /order:\s*-1/, 'der Saldo steht vor seiner Herleitung');
  assert.match(band.body, /grid-template-areas:\s*"label value"\s*"trend value"/,
    'Label und Trend links, der Betrag rechts - eine flache Zeile statt einer vollen Karte');
  const rows = rules.find((r) => r.at.some((a) => /max-width:\s*639px/.test(a))
    && r.selector.trim() === '.budget-overview .metric-grid:not(.metric-grid--expenses-only)');
  assert(rows && /grid-auto-rows:\s*auto/.test(rows.body),
    'ohne auto zoege die geteilte 1fr-Regel den flachen Kopfwert auf Kartenhoehe auf');
});

/* MOBIL GEHOERT DER PLATZ DEM HAUPTBUCH (Re-Critique 2026-09-27, M4 / A5
 * P2-5). Bei 390x844 stand die erste Buchung bei y=634: Bilanz-Titel, drei
 * Karten und das Top-3-Diagramm davor. Jetzt EIN Zeilentraeger (Saldo mit
 * Ein/Aus, „Alle Kategorien (N)"), dessen Zeilen Karten und Diagramm
 * aufklappen - gemessen y=342. Ab 640px bleibt alles beim Alten. */
test('Uebersicht mobil: EINE Kopfzeile, Karten und Diagramm eingeklappt, das Hauptbuch zuerst (M4)', () => {
  // Der ECHTE Render-Pfad: der Traeger steht vorn in der Seitenleiste, die
  // Karten stecken im Bereich, den seine Bilanz-Zeile steuert.
  const html = uebersicht({
    month: monthKey(0), entries: [zeile()],
    summary: { ...summe, byCategory: [{ category: 'housing', income: 0, expenses: -950, total: -950 }] },
  });
  const aside = html.indexOf('<div class="budget-overview__aside">');
  const glance = html.indexOf('<div class="row-carrier budget-glance');
  // lit setzt das gebundene class hinter das statische id (Phase 4, 2c).
  const details = html.indexOf('<div id="budget-balance-details" class="budget-balance-details">');
  assert.ok(aside >= 0 && glance > aside && details > glance, 'Traeger vorn in der Seitenleiste, dahinter der Bilanz-Bereich');
  const inDetails = html.slice(details, html.indexOf('budget-pending-note') >= 0 ? html.indexOf('budget-pending-note') : html.indexOf('budget-chart-section'));
  assert.match(inDetails, /class="budget-summary-head"[\s\S]*class="metric-grid/, 'Titel, „Nur Ausgaben" und die Karten samt Trend warten hinter der Zeile');
  // Reihenfolge frei: lit setzt das gebundene aria-expanded hinter die statischen Attribute.
  assert.match(html, /<button (?=[^>]*type="button")(?=[^>]*class="budget-glance__row budget-glance__balance")(?=[^>]*id="budget-balance-more")(?=[^>]*aria-expanded="false")(?=[^>]*aria-controls="budget-balance-details")/,
    'die Bilanz-Zeile ist ein Aufklapper mit Zustand');
  assert.match(html, /budget-glance__value budget-glance__value--positive">[^<]*2\.050,00/, 'Saldo mit dem Ton der Saldo-Karte');
  assert.match(html, /budget-glance__flow">budget\.income ?<span class="budget-glance__amount">[^<]*3\.000,00/, 'Einnahmen inline');
  assert.match(html, /budget-glance__flow">budget\.expenses ?<span class="budget-glance__amount">[^<]*950,00/, 'Ausgaben inline');
  assert.match(html, /<button (?=[^>]*id="budget-categories-more")(?=[^>]*aria-expanded="false")(?=[^>]*aria-controls="budget-chart")[^>]*>\s*<span class="budget-glance__title">budget\.showAllCategories/,
    'die Kategorien-Zeile steuert das Diagramm');

  // Nur Ausgaben: die Zeile traegt allein die Ausgaben; ohne Kategorien keine
  // zweite Zeile, die nichts aufklappt.
  const nur = uebersicht({ month: monthKey(0), entries: [zeile()], summary: summe, expensesOnly: true });
  assert.match(nur, /budget-glance__label">budget\.expenses</);
  assert.doesNotMatch(nur, /budget-glance__flows|id="budget-categories-more"/);
  // Ein Zukunftsmonat heisst auch in der Zeile Prognose und verliert den Ton.
  const zukunft = uebersicht({ month: monthKey(1), entries: [zeile({ date: `${monthKey(1)}-01` })], summary: summe });
  assert.match(zukunft, /budget-glance__label">budget\.summaryTitleForecast<\/span>\s*<span class="budget-glance__value budget-glance__value--forecast">/);

  // CSS: den Traeger gibt es nur unter 640px; dort ist eingeklappt nichts
  // davon zu sehen, der zweite Diagramm-Knopf entfaellt. Der Traeger selbst
  // steht seit R16 in panel.css (Inventar und Haushaltshilfe nutzen ihn auch).
  const rules = [...eachRule(budgetCss), ...eachRule(read('../public/styles/panel.css'))];
  const phone = (r) => r.at.some((a) => /max-width:\s*639px/.test(a));
  const base = rules.find((r) => r.at.length === 0 && r.selector.trim() === '.budget-glance');
  assert(base && /display:\s*none/.test(base.body), 'ab 640px gibt es keinen Traeger');
  const shown = rules.find((r) => phone(r) && r.selector.trim() === '.budget-glance');
  assert(shown && /display:\s*block/.test(shown.body), 'unter 640px steht der Traeger');
  const hidden = rules.find((r) => phone(r) && /display:\s*none/.test(r.body)
    && /\.budget-balance-details:not\(\.is-expanded\)/.test(r.selector));
  assert(hidden, 'eingeklappt keine Karten');
  assert.match(hidden.selector, /\.budget-overview \.budget-chart-section:not\(\.is-expanded\)/, 'eingeklappt kein Diagramm');
  assert.match(hidden.selector, /\.budget-overview \.budget-chart-more\b/, 'nur EIN sichtbarer Knopf je Breite');
  assert(!rules.some((r) => !phone(r) && /budget-balance-details:not/.test(r.selector)),
    'ab 640px bleiben die Karten stehen');
});

test('Uebersicht mobil: beide Diagramm-Knoepfe melden denselben Zustand, die Bilanz klappt ohne Neuaufbau (M4)', () => {
  const vorher = { categoriesExpanded: budgetUi.state.categoriesExpanded, balanceExpanded: budgetUi.state.balanceExpanded };
  const knopf = (label) => {
    const attrs = {};
    const text = { textContent: label };
    return { attrs, text, setAttribute: (k, v) => { attrs[k] = v; }, querySelector: (sel) => (sel === '.budget-chart-more__label' && label ? text : null) };
  };
  const kopf = knopf('alt');
  const zeileKnopf = knopf(null);
  const bilanz = knopf(null);
  const klassen = {};
  const bereich = (name) => ({ classList: { toggle: (c, on) => { klassen[name] = on; } } });
  const container = {
    querySelector: (sel) => ({
      '.budget-chart-section': bereich('chart'),
      '#budget-balance-details': bereich('details'),
      '#budget-balance-more': bilanz,
    })[sel] ?? null,
    querySelectorAll: (sel) => (sel === '#budget-chart-more, #budget-categories-more' ? [kopf, zeileKnopf] : []),
  };
  try {
    Object.assign(budgetUi.state, { categoriesExpanded: false, balanceExpanded: false, summary: { byCategory: [1, 2] } });
    budgetUi.toggleCategoryChartForTest(container);
    assert.equal(klassen.chart, true);
    assert.equal(kopf.attrs['aria-expanded'], 'true');
    assert.equal(zeileKnopf.attrs['aria-expanded'], 'true', 'die Zeile im Traeger zieht mit');
    assert.equal(kopf.text.textContent, 'budget.showFewerCategories');
    budgetUi.toggleBalanceDetailsForTest(container);
    assert.equal(klassen.details, true);
    assert.equal(bilanz.attrs['aria-expanded'], 'true');
    budgetUi.toggleBalanceDetailsForTest(container);
    assert.equal(klassen.details, false);
    assert.equal(bilanz.attrs['aria-expanded'], 'false');
  } finally {
    Object.assign(budgetUi.state, vorher);
  }
  const src = withoutHtmlComments(budget);
  assert.match(src, /querySelector\('#budget-categories-more'\)\?\.addEventListener\('click', toggleCategoryChart\)/);
  assert.match(src, /querySelector\('#budget-balance-more'\)\?\.addEventListener\('click', toggleBalanceDetails\)/);
});

// --------------------------------------------------------
// Betraege mit gleich breiten Ziffern (Critique 2026-09-25, Schritt 3)
// --------------------------------------------------------

/**
 * Jeder Betrag des Budget-Moduls steht in `tabular-nums`: sonst springen
 * Spalten von Betraegen je nach Ziffernform („1,11 €" schmaler als „8,88 €"),
 * und untereinander stehende Summen fluchten nicht. Gemessen fehlte die Regel
 * an Konten, Darlehen, Statistik, Abos und Aufteilung.
 *
 * ZWEI QUELLEN, damit der Guard nicht an einer Liste erblindet: die benannten
 * Betragsklassen aus der Critique UND jede Klasse, deren Element im Markup
 * direkt einen Betrag rendert (`${money(`, `${formatAmount(`, ...). Gedeckt
 * ist eine Klasse, wenn eine Regel mit `tabular-nums` sie im letzten Glied
 * ihres Selektors nennt - `font-variant-numeric` erbt, also deckt auch der
 * Traeger (`.split-debt`) sein `<strong>`.
 */
test('Betraege im Budget-Modul stehen in tabular-nums (benannt und aus dem Markup)', () => {
  const sheets = ['budget', 'subscriptions', 'split-expenses', 'panel', 'layout', 'list-row', 'typography']
    .map((name) => read(`../public/styles/${name}.css`));
  const tabular = [];
  for (const src of sheets) {
    for (const rule of eachRule(src)) {
      if (/font-variant-numeric:\s*tabular-nums/.test(rule.body)) {
        tabular.push(...rule.selector.split(',').map((part) => part.trim()));
      }
    }
  }
  const lastCompound = (selector) => selector.split(/[\s>+~]+/).filter(Boolean).pop() ?? '';
  const classesOf = (selector) => [...selector.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
  const covered = (selector) => tabular.includes(selector)
    || classesOf(selector).some((cls) => tabular.some((tab) => classesOf(lastCompound(tab)).includes(cls)));

  const named = [
    '.budget-account__balance', '.subscriptions-chart-row > strong',
    '.subscription-card__cost', '.subscriptions-chart__figure strong', '.split-expense__amount',
    '.split-debt strong', '.budget-loan-card__amounts span', '.budget-loans__summary',
    '.budget-stats__readout', '.budget-stats__legend-item', '.metric-card__trend',
  ];

  const pages = [pageSource('budget'), budgetPartSource('stats.ts'), budgetPartSource('plans.ts'), pageSource('subscriptions'), pageSource('split-expenses')];
  const amountFn = String.raw`\$\{\s*(?:money|fmt|formatAmount|formatMoney)\(`;
  const direct = new RegExp(String.raw`<\w+\s+class="([^"]*)"[^>]*>[^<]{0,160}?` + amountFn, 'g');
  const wrapped = new RegExp(String.raw`<\w+\s+class="([^"]*)"[^>]*>\s*<\w+[^>]*>\s*` + amountFn, 'g');
  const derived = new Set();
  for (const src of pages) {
    for (const re of [direct, wrapped]) {
      for (const m of src.matchAll(re)) {
        const first = m[1].split(/\s+/).find((cls) => cls && !cls.includes('$'));
        if (first) derived.add(`.${first}`);
      }
    }
  }
  assert.ok(derived.size >= 6, `nur ${derived.size} Betragsklassen im Markup gefunden - misst der Scanner noch?`);

  // BEKANNTE LUECKE (Budget PR 2c): der Kopf des Kontoauszugs zeigt Startsaldo
  // und Kreditrahmen ohne tabular-nums. Der Scanner sah sie erst, als `esc(`
  // vor formatAmount wegfiel; die Regel nachzuziehen aenderte den Seiten-Golden
  // (computed style) und gehoert in einen eigenen Schritt. Faellt die Luecke,
  // faellt dieser Eintrag mit (der Test meldet dann `known` als ueberzaehlig).
  const known = ['.budget-list-header__filter'];
  const missing = [...new Set([...named, ...derived])].filter((selector) => !covered(selector) && !known.includes(selector));
  assert.deepEqual(missing, [], `Betraege ohne tabular-nums: ${missing.join(', ')}`);
  assert.deepEqual(known.filter((selector) => covered(selector)), [], 'eine bekannte Luecke ist geschlossen: aus `known` streichen');
});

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

test('Zukunftsmonat: die Bilanz heisst Prognose, der Saldo verliert den Ton der Tatsache', () => {
  const zukunft = uebersicht({ month: monthKey(1), entries: [zeile({ date: `${monthKey(1)}-01` })], summary: summe });
  assert.match(zukunft, /id="budget-summary-title">budget\.summaryTitleForecast</, 'der Titel sagt es als Text');
  assert.match(zukunft, /class="metric-card budget-balance-card metric-card--forecast metric-card--lead"/); // seit R18 fuehrt der Saldo
  assert.doesNotMatch(zukunft, /metric-card--balance-positive/, 'kein gruener Saldo fuer Geld, das nicht geflossen ist');
  const jetzt = uebersicht({ month: monthKey(0), entries: [zeile()], summary: summe });
  assert.match(jetzt, /id="budget-summary-title">budget\.summaryTitle</);
  assert.match(jetzt, /metric-card--balance-positive/, 'der laufende Monat bleibt eine Bilanz');
  const rule = [...eachRule(panelCss)].find((r) => r.selector.trim() === '.metric-card--forecast .metric-card__value');
  assert(rule && /--color-text-secondary/.test(rule.body));
});

test('Zeilen nach heute: Ring statt Punkt, im laufenden Monat mit benanntem Symbol', () => {
  const morgen = todayKey() < `${monthKey(0)}-28` ? `${monthKey(0)}-28` : null;
  if (morgen) {
    const html = uebersicht({ month: monthKey(0), entries: [zeile({ date: morgen }), zeile({ id: 42, date: `${monthKey(0)}-01` })], summary: summe });
    assert.equal((html.match(/budget-entry--upcoming/g) ?? []).length, 1, 'nur die Zeile nach heute');
    assert.match(html, /role="img" aria-label="budget\.upcomingLabel"/);
  }
  const zukunft = uebersicht({ month: monthKey(1), entries: [zeile({ date: `${monthKey(1)}-02` })], summary: summe });
  assert.match(zukunft, /budget-entry--upcoming/);
  assert.doesNotMatch(zukunft, /budget\.upcomingLabel/, 'im Prognose-Monat sagt es der Titel, nicht jede Zeile');
  const erwartet = uebersicht({ month: monthKey(1), entries: [zeile({ date: `${monthKey(1)}-02`, is_pending: 1 })], summary: summe });
  assert.doesNotMatch(erwartet, /budget-entry--upcoming/, 'eine erwartete Buchung hat ihre eigene Markierung');
  const ring = [...eachRule(budgetCss)].find((r) => r.selector.trim() === '.budget-entry--upcoming .budget-entry__indicator');
  assert(ring && /background-color:\s*transparent/.test(ring.body) && /box-shadow/.test(ring.body), 'Form statt Farbe');
});

test('Kennzahlen: Einnahmen und Ausgaben in Label-Farbe, Farbe nur am Saldo und am Trend', () => {
  for (const kind of ['income', 'expenses']) {
    const rule = [...eachRule(panelCss)].find((r) => r.selector.trim() === `.metric-card--${kind}   .metric-card__value`
      || r.selector.trim() === `.metric-card--${kind} .metric-card__value`);
    assert.ok(rule, `.metric-card--${kind} fehlt`);
    assert.match(rule.body, /var\(--color-text-primary\)/);
    assert.doesNotMatch(rule.body, /--color-(success|danger)/, `${kind}: 28px Rot/Gruen ist konkurrierender Alarm`);
  }
  const bar = [...eachRule(budgetCss)].filter((r) => r.at.length === 0 && r.selector.trim() === '.budget-bar-row__amount');
  assert.ok(bar.some((r) => /color:\s*var\(--color-text-primary\)/.test(r.body)), 'Kategoriebetraege in Label-Farbe, den Ton traegt der Balken');
  assert.doesNotMatch(budget, /class="budget-bar-row__amount" style="color:/);
});

test('Loeschknoepfe nennen, WAS sie loeschen', () => {
  // Seit R14 P8 steht Loeschen einer Buchung nur noch in ihrem Blatt (die
  // Zeile traegt keinen Papierkorb mehr, siehe „EINE Zeilenbedienung" unten);
  // der Name mit Objekt gilt dort.
  assert.match(budget, /id="bm-delete" aria-label="\$\{t\('budget\.deleteLabel', \{ title: entry\.title \}\)\}"/);
  const de = JSON.parse(read('../public/locales/de.json'));
  assert.match(de.budget.deleteLabel, /\{\{title\}\}/);
});

test('der Titel-Knopf einer Buchung trifft auf seiner ganzen Hoehe', () => {
  // Gemessen 34-35px von 44px: die Meta-Zeile malte sich ueber das Polster.
  const title = [...eachRule(budgetCss)].find((r) => r.selector.trim() === 'button.budget-entry__title');
  assert.match(title.body, /position:\s*relative/);
  assert.match(title.body, /z-index:\s*1/);
  const chip = [...eachRule(budgetCss)].find((r) => r.selector.trim() === '.budget-responsible-chip');
  assert.match(chip.body, /z-index:\s*2/, 'der Zustaendigen-Chip in der Meta-Zeile bleibt treffbar');
});

test('Buchungsdialog: Betrag zuerst und gross, Seltenes hinter „Weitere Angaben", Formularbreite', () => {
  const start = budget.indexOf('function openBudgetModal(');
  const modal = budget.slice(start, budget.indexOf('\nfunction ', start + 10));
  const pos = (needle) => { const i = modal.indexOf(needle); assert.ok(i >= 0, `${needle} fehlt`); return i; };
  assert.ok(pos('id="bm-amount"') < pos('id="bm-title"'), 'der Betrag steht vor dem Titel - und bekommt als erstes Feld den Erstfokus');
  assert.ok(pos('id="bm-title"') < pos('id="bm-category"'));
  assert.ok(pos('id="bm-category"') < pos('id="bm-date"'));
  assert.match(modal, /class="form-input budget-amount-input" id="bm-amount" \$\{amountAttrs\(entryCurrency, absAmount\)\}/, 'der Betrag ist der D1-Baustein (lit-Zwilling amountAttrs)');
  const adv = pos('${advancedSectionMarkup(html`');
  for (const rare of ['id="bm-visibility"', 'responsiblePickerHtml(', "budgetToggleHtml('bm-recurring'", 'renderDocumentAttachField(']) {
    assert.ok(pos(rare) > adv, `${rare} gehoert hinter „Weitere Angaben"`);
  }
  assert.ok(pos('id="bm-date"') < adv);
  // DAS KONTO STEHT VORNE (Critique R21, a4): hinter „Weitere Angaben" klappte
  // es am Telefon unter den Fuss, und wer Konten fuehrt, bucht auf eines. Es
  // folgt dem Datum, vor dem Aufklapper - und schaltet mit dem Buchungstyp.
  assert.ok(pos('id="bm-date"') < pos('      ${accountField}') && pos('      ${accountField}') < adv, 'das Konto steht zwischen Datum und „Weitere Angaben"');
  // Seit R22 (D9) teilen Datum und Konto eine Zeile; die Zeile schaltet der Buchungstyp.
  assert.match(modal, /const accountField = hasAccounts \? html`\s*<div class="form-group">/, 'ohne Konten kein Feld, mit Konten eines');
  assert.match(modal, /<div class="budget-entry-pair js-entry-field">[\s\S]*?id="bm-date"[\s\S]*?\$\{accountField\}\s*<\/div>/, 'die Zeile aus Datum und Konto schaltet der Buchungstyp');
  assert.doesNotMatch(modal, /entry\.account_id != null\s*\|\|/, 'ein gesetztes Konto oeffnet den Riegel nicht mehr - es steht davor');
  // Der Aufklapper traegt den Namen des Bausteins ("Weitere Angaben", D15) -
  // kein eigenes Budget-Wort daneben.
  assert.doesNotMatch(modal, /budget\.moreDetails/);
  assert.match(modal, /entry\.responsible_users\?\.length/, 'eine gesetzte Zustaendigkeit oeffnet den Riegel beim Bearbeiten');
  assert.match(modal, /size: 'md'/, '400px fuer zehn Felder waren schmaler als jeder andere Formulardialog');
  const input = [...eachRule(budgetCss)].find((r) => r.selector.trim() === '.budget-amount-input');
  assert.match(input.body, /font-variant-numeric:\s*tabular-nums/);
  assert.match(input.body, /font-size:\s*var\(--text-xl\)/);
  const add = [...eachRule(budgetCss)].find((r) => r.selector.trim() === '.budget-inline-add::before');
  assert.ok(add && /height:\s*var\(--target-base\)/.test(add.body), '„+ Kategorie" traf nur 25px');
  // R21 S9b (a4): die Zeile ist so hoch wie ein Label - mit der Zielhoehe stand
  // „Kategorie" 43px statt 32 unter dem Feld darueber. Die Treffflaeche waechst
  // vom Knopf aus nach oben (in die Fuge), nie ins Auswahlfeld darunter.
  assert.match(add.body, /(?:^|;)\s*bottom:\s*0/, 'die Treffflaeche endet an der Unterkante des Knopfs');
  assert.doesNotMatch(add.body, /translateY|(?:^|;)\s*top:/, 'und ist nicht mehr um die Mitte zentriert');
  const head = [...eachRule(budgetCss)].find((r) => r.selector.trim() === '.budget-field-header');
  assert.doesNotMatch(head.body, /min-height/, 'die Zeile traegt keine Zielhoehe');
  assert.match(head.body, /margin-bottom:\s*var\(--space-1\)/, 'und den Abstand eines Labels zum Feld');
});

test('Darlehen: hoechstens ein Primaerknopf - die Rate buchen ist sekundaer', () => {
  const card = budgetUi.renderLoanCard({
    id: 1, title: 'Auto', borrower: 'Mike', direction: 'lent', paid_amount: 200, total_amount: 1200,
    remaining_amount: 1000, paid_installments: 1, installment_count: 6, next_due_month: monthKey(1), currency: 'EUR',
  });
  assert.match(card, /data-action="loan-pay"/);
  assert.doesNotMatch(card, /btn--primary/, 'drei Darlehen zeigten drei violette Primaerknoepfe');
});

test('Statistik wiederholt die Uebersicht nicht: Vergleich je Kategorie und aufsummierter Verlauf', () => {
  const src = withoutHtmlComments(stats);
  assert.doesNotMatch(src, /class="metric-grid"|metric-card--income|metric-card--expenses/,
    'die drei Kennzahl-Karten der Uebersicht standen hier 1:1 noch einmal');
  assert.match(src, /api\.get\(`\/budget\/stats\?range=\$\{view\.range\}&anchor=\$\{addLocalDays\(data\.from, -1\)\}/,
    'der Vorzeitraum kommt vom selben Endpunkt, verankert am Tag davor');
  assert.match(src, /trendTemplate\(\{ delta, text/, 'die Veraenderung spricht die Trend-Sprache der Karten');
  assert.match(src, /budgetMaxOwn|const max = Math\.max\(\.\.\.rows\.map/, 'jeder Block nach seinem eigenen Maximum');
  assert.match(src, /const cumulative = s\.length > 0 && /);
  assert.match(src, /cumulative \? running\(rawIncomes\) : rawIncomes/);
  assert.match(src, /statsTrendTitleCumulative/);
  const wiring = src.match(/function wireTrendPoints[\s\S]*?\n\}/)[0];
  assert.match(wiring, /addEventListener\('pointermove'/, 'die ganze Flaeche waehlt den naechsten Tag - ein Punkt war 10-24px breit');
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
test('R19: eine Ratenzeile nennt den Partner, die Meta-Zeile Datum und Rate', () => {
  const sparkasse = { id: 1, title: 'Baufinanzierung', borrower: 'Sparkasse', installment_count: 312, direction: 'borrowed' };
  const mike = { id: 2, title: 'Darlehen an Mike', borrower: 'Onkel Mike', installment_count: 6 };
  const auto = { id: 3, title: 'Autokredit', borrower: 'sparkasse ', installment_count: 48, direction: 'borrowed' };
  assert.equal(budgetUi.loanRowTitle(sparkasse, [sparkasse, mike]), 'Sparkasse', 'der Gegenpartner ist der Titel');
  assert.equal(budgetUi.loanRowTitle(sparkasse, [sparkasse, mike, auto]), 'Baufinanzierung',
    'teilen zwei Darlehen den Partner, unterscheidet sie ihr Name');
  assert.equal(budgetUi.loanRowTitle({ id: 4, title: 'Privat', borrower: '' }, []), 'Privat', 'ohne Partner der Name des Darlehens');
  const row = budget.slice(budget.indexOf('function renderLoanPaymentEntry('), budget.indexOf('function renderLoansPage('));
  assert.match(row, /const rowTitle = loanRowTitle\(loan\);/);
  assert.doesNotMatch(row, /loanPaymentTitle/, 'kein generiertes Praefix in der Zeile');
  // R20: der Trenner gehoert zur Rate und haengt beim Umbruch nicht mehr am Zeilenende.
  assert.match(row, /const meta = html`<span class="budget-entry__date">\$\{formatEntryDate\(payment\.paid_date\)\}<\/span><span class="budget-entry__installment"><span class="budget-entry__sep" aria-hidden="true">·<\/span>\$\{installment\}<\/span>`;/,
    'Datum · Rate x von y - das Darlehen steht schon im Titel');
  const rules = [...eachRule(budgetCss)];
  assert.ok(rules.some((r) => r.selector.trim() === '.budget-entry--loan .budget-entry__meta' && /white-space:\s*normal/.test(r.body)),
    'die Rate wird nicht gekappt, die Zeile bricht zwischen Datum und Rate');
  assert.ok(rules.some((r) => r.selector.trim() === '.budget-entry__installment' && /white-space:\s*nowrap/.test(r.body)));
});

test('R19: die Abo-Beschreibung steht schmal in der Metazeile, der Plan kappt keinen Kategorienamen', async () => {
  const src = pageSource('subscriptions');
  assert.match(src, /<span class="subscription-card__meta-desc">\$\{subscription\.description \|\| rowCategoryLabel\(subscription\)\}<\/span>/);
  const narrow = [...eachRule(subscriptionsCss)].filter((r) => r.at.some((a) => /subscriptions-list \(max-width:\s*559px\)/.test(a)));
  assert.ok(narrow.some((r) => r.selector.trim() === '.subscription-card__title-row > .subscription-card__desc' && /display:\s*none/.test(r.body)),
    'schmal weicht die Beschreibung aus der Titelzeile');
  const desc = narrow.find((r) => r.selector.trim() === '.subscription-card__meta > .subscription-card__meta-desc');
  assert.match(desc?.body ?? '', /flex:\s*1 0 100%/, 'als eigene erste Metazeile');
  const base = [...eachRule(subscriptionsCss)].find((r) => r.at.length === 0 && r.selector.includes('.subscription-card__meta-desc'));
  assert.match(base?.body ?? '', /display:\s*none/, 'breit genau eine Fassung: die in der Titelzeile');
  const label = [...eachRule(budgetCss)].find((r) => r.selector.trim() === '.budget-plan-row__label');
  assert.doesNotMatch(label.body, /white-space:\s*nowrap|text-overflow:\s*ellipsis/, 'der Plan kappt keinen Kategorienamen');
  assert.match(label.body, /overflow-wrap:\s*anywhere/);
});

test('Abo-Zeile: Metaangaben brechen um statt unter den Betrag zu laufen', async () => {
  const rules = [...eachRule(subscriptionsCss)];
  const parts = (selector) => selector.split(',').map((part) => part.trim());
  const meta = rules.filter(({ selector }) => parts(selector)
    .some((sel) => /\.subscription-card__(?:meta|due)\b/.test(sel)));
  assert.ok(meta.length >= 3, 'Regeln der Metazeile nicht gefunden');
  for (const { selector, body } of meta) {
    // Die Beschreibung (R19: schmal die erste Metazeile) ist keine Warnung,
    // sondern Freitext bis 5000 Zeichen - sie ist EINE Zeile mit Ellipse, und
    // weil sie die ganze Spaltenbreite nimmt (`flex: 1 0 100%`) und abschneidet,
    // laeuft auch sie nie unter den Betrag. Geprueft unten.
    if (/__meta-desc\b/.test(selector)) continue;
    assert.doesNotMatch(body, /white-space:\s*(?:nowrap|pre)\b/,
      `${selector}: ein unzerbrechliches Stueck in der Metazeile laeuft unter den Betrag`);
    assert.doesNotMatch(body, /text-overflow:\s*ellipsis|overflow:\s*hidden/,
      `${selector}: der Ueberfaellig-Hinweis ist eine Warnung und wird nicht abgeschnitten`);
  }
  const base = (sel) => rules.find(({ selector, at }) => at.length === 0 && parts(selector).includes(sel))?.body ?? '';
  assert.match(base('.subscription-card__meta'), /flex-wrap:\s*wrap/);
  assert.match(base('.subscription-card__due'), /flex-wrap:\s*wrap/,
    'Datum und Relativangabe umbrechen als zwei Einheiten');
  assert.match(base('.subscription-card__body'), /min-width:\s*0/, 'die Textspalte darf schrumpfen');
  const columns = base('.subscription-card__main').match(/grid-template-columns:\s*([^;]+)/)?.[1] ?? '';
  assert.match(columns, /^auto\s+minmax\(0,\s*1fr\)\s+auto$/, 'Marke fest, Text schrumpft, Betrag als eigene Spalte');
  assert.match(base('.subscription-card__cost'), /white-space:\s*nowrap/, 'der Betrag schrumpft nicht');

  // The test hooks take partial rows and fake nodes on purpose, as they did when the page was untyped JS; the parts themselves are typed.
  const { __test: abos } = /** @type {any} */ (await import('../public/pages/subscriptions/index.ts'));
  const html = markupOf(abos.renderCard({
    id: 7, name: 'Streaming', description: '', status: 'active', enabled: 1, amount: 39, currency: 'EUR',
    monthly_base: 39, next_payment_date: '2020-01-01', billing_cycle: 'monthly', cycle_interval: 1,
    reminder_days: 3, end_type: 'never',
  }));
  // Inhalt des Faelligkeits-Elements ueber die Verschachtelung, nicht bis zum ersten `</span>`.
  const open = '<span class="subscription-card__due subscription-card__due--overdue">';
  const start = html.indexOf(open);
  let due;
  if (start >= 0) {
    const tags = /<\/?span\b[^>]*>/g;
    tags.lastIndex = start + open.length;
    for (let depth = 1, m; (m = tags.exec(html));) {
      depth += m[0].startsWith('</') ? -1 : 1;
      if (depth === 0) { due = html.slice(start + open.length, m.index); break; }
    }
  }
  assert.ok(due, 'ueberfaellige Faelligkeit nicht gefunden');
  const units = [...due.matchAll(/<span[^>]*>([^<]*)<\/span>/g)].map((m) => m[1].trim());
  assert.equal(units.length, 2, `Datum und Relativangabe sind getrennte Einheiten: ${due}`);
  assert.match(units[1], /overdueDays/, 'die zweite Einheit ist der Ueberfaellig-Hinweis');
  // Zerlegen statt Ersetzen: gefragt ist nur, ob zwischen den Einheiten etwas
  // steht - ein Ersetzen liest sich fuer CodeQL wie eine HTML-Bereinigung.
  const loose = due.split(/<span[^>]*>[^<]*<\/span>|<i[^>]*><\/i>/).filter((teil) => teil.trim() !== '');
  assert.deepEqual(loose, [], 'ausserhalb der beiden Einheiten steht kein loser Text');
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

test('die Statistik steht ab 960px Container auf der Budget-Bahn: Verlauf und Vergleich links, Anteile rechts (A5 P2-5)', () => {
  // Die drei Diagramme standen untereinander auf 720px und endeten 404px vor
  // der Bahn, an der jeder andere Reiter endet (Critique 2026-09-26). Die
  // Statistik nimmt dieselbe Zweispalte wie die Uebersicht - dieselbe Abfrage,
  // dieselben Spalten, sonst springt die rechte Kante beim Reiterwechsel.
  const cellOf = (id) => stats.match(new RegExp(`<div id="${id}" class="([^"]+)"`))?.[1];
  const gridAt = stats.indexOf('class="budget-stats__grid"');
  assert.ok(gridAt > 0, 'budget-stats.js baut kein .budget-stats__grid');
  for (const id of ['budget-stats-trend', 'budget-stats-cat', 'budget-stats-donut']) {
    assert.ok(stats.indexOf(`id="${id}"`) > gridAt, `#${id} steht nicht im Raster`);
  }
  assert.equal(cellOf('budget-stats-trend'), 'budget-stats__main');
  assert.equal(cellOf('budget-stats-cat'), 'budget-stats__main budget-stats__main--wide');
  assert.equal(cellOf('budget-stats-donut'), 'budget-stats__aside');

  const rules = [...eachRule(budgetCss)];
  const inQuery = (sel, re) => rules.find(({ selector, body, at }) => selector.trim() === sel && re.test(body)
    && at.some((a) => /@container\s+budget-page\s*\(\s*min-width:\s*960px\s*\)/.test(a)));
  const statsGrid = inQuery('.budget-stats__grid', /display:\s*grid/);
  assert.ok(statsGrid, '.budget-stats__grid wird unter @container budget-page (min-width: 960px) nicht zum Raster');
  const overview = inQuery('.budget-overview', /display:\s*grid/);
  const columns = (body) => body.match(/grid-template-columns:([^;]+);/)?.[1].replace(/\s+/g, ' ').trim();
  assert.ok(columns(statsGrid.body), 'das Raster der Statistik nennt keine Spalten');
  assert.equal(columns(statsGrid.body), columns(overview.body),
    'Statistik und Uebersicht teilen dieselben Spalten - sonst endet die Bahn je Reiter woanders');
  const aside = inQuery('.budget-stats__aside', /grid-column:\s*2/);
  assert.ok(aside, 'die Ausgaben-Anteile stehen ab 960px nicht in der zweiten Spalte');
  const main = inQuery('.budget-stats__main', /grid-column:\s*1/);
  assert.ok(main, 'Verlauf und Vergleich stehen ab 960px nicht in der ersten Spalte');
});

/* R16 Schritt 2b (Critique 2026-10-05): der Ring stand im Markup hinter den
 * Balken (mobil 874px entfernt, daneben 198px leer) und am Desktop in einer
 * Leiste ueber beide Zeilen, die unter ihm leer blieb. Dazu "0 EUR" 3px neben
 * dem ersten Datum und eine unbeschriftete Marke am letzten Datenpunkt.
 * Gegen den Stand davor rot gelaufen. */
test('R16: der Anteilsring ist der Kopf der Kategorieliste - keine leere Leiste, kein Anheften', () => {
  const order = ['budget-stats-trend', 'budget-stats-donut', 'budget-stats-cat'].map((id) => stats.indexOf(`id="${id}"`));
  assert.ok(order[0] > 0 && order[0] < order[1] && order[1] < order[2], 'Markup: Verlauf, Ring, Balken');
  const rules = [...eachRule(budgetCss)];
  const wide = (sel) => rules.filter(({ selector, at }) => selector.trim() === sel
    && at.some((a) => /@container\s+budget-page\s*\(\s*min-width:\s*960px\s*\)/.test(a))).map((r) => r.body).join(';');
  assert.match(wide('.budget-stats__aside'), /grid-row:\s*1\s*;/, 'der Ring endet mit der ersten Zeile');
  assert.doesNotMatch(wide('.budget-stats__aside'), /position:\s*sticky|span 2/, 'keine Leiste ueber beide Zeilen');
  assert.match(wide('.budget-stats__main--wide'), /grid-column:\s*1\s*\/\s*-1/, 'die Balken nehmen die ganze Bahn');
  assert.match(wide('.budget-stats__main--wide .budget-chart-section'), /max-width:\s*none/);
  // Der Satz zum Ring stand seit R16 sichtbar daneben. Seit R18 traegt der Ring
  // seine Summe in der Mitte, der Satz ist wieder die zugaengliche Beschreibung
  // (eigener Test unten: "R18: der Ring traegt seine Summe").
  assert.match(stats, /<p class="sr-only">\$\{summary\}<\/p>\s*<div class="budget-stats__card budget-stats__donut-wrap">/);
  // Die Marke erscheint erst auf Zeigen, Tippen oder Tastatur.
  assert.match(stats, /show\(initial, \{ mark: false \}\);/);
  assert.match(stats, /classList\.toggle\('is-active', mark && i === index\)/);
});

test('R16: der unterste Achsenwert sitzt auf seiner Linie statt in der Zeile der X-Beschriftung', async () => {
  const { chartGridMarkup, CHART } = await import('../public/utils/chart.js');
  const ticks = [...chartGridMarkup(0, 6000, (v) => String(v), CHART, 3).matchAll(/<text[^>]*class="chart__axis chart__axis--y"[^>]*>/g)].map((m) => m[0]);
  assert.equal(ticks.length, 4);
  assert.match(ticks.at(-1), /dy="-0\.6em"/, 'der Grundwert ist um eine halbe Schrifthoehe gehoben');
  for (const tick of ticks.slice(0, -1)) assert.doesNotMatch(tick, /dy=/, 'die uebrigen Werte bleiben mittig auf ihrer Linie');
});

// --------------------------------------------------------
// Runde 8 (Re-Critique 2026-09-27, A5): Zustaende, die luegen oder schweigen
// --------------------------------------------------------

const budgetCode = budget.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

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

test('der Buchungstyp ist ein .segmented mit radiogroup und angesagtem Zustand (R8 H3, A5 P1-1)', () => {
  const neu = typRadios(buchungsDialog({ mode: 'create' }).content);
  assert.ok(neu.group, 'die Typwahl ist kein .segmented budget-type-toggle');
  assert.match(neu.group, /role="radiogroup"/, 'die Typwahl traegt kein role="radiogroup"');
  assert.match(neu.group, /aria-label="budget\.typeGroupLabel"/, 'die Gruppe hat keinen Namen');
  assert.deepEqual(neu.state, { expense: 'true', income: 'false', loan: 'false' },
    'neu: Ausgabe angesagt, die anderen beiden nicht');
  for (const b of neu.radios) assert.match(b, /class="segmented__item/, `${b.slice(0, 40)} ist kein Kanon-Segment`);

  const darlehen = typRadios(buchungsDialog({ mode: 'create', initialType: 'loan' }).content);
  assert.deepEqual(darlehen.state, { expense: 'false', income: 'false', loan: 'true' },
    'vom Darlehens-Leerzustand aus steht der Zustand schon im Markup auf Darlehen');

  const einnahme = typRadios(buchungsDialog({ mode: 'edit', entry: { id: 1, title: 'Lohn', amount: 1200, category: 'salary', subcategory: '', date: '2026-06-03' } }).content);
  assert.deepEqual(einnahme.state, { expense: 'false', income: 'true' },
    'beim Bearbeiten einer Einnahme ist Einnahme angesagt, Darlehen gibt es dort nicht');
  assert.doesNotMatch(budget, /amount-type-btn/, 'die eigene Bauart .amount-type-btn lebt weiter');

  // Verhalten aus der geteilten Schicht: Pfeiltasten, Roving-Tabindex und
  // aria-checked kommen von wireTablist im select-Modus, die Kapsel vom
  // geteilten Indikator - keine eigenen Klick-Handler je Knopf.
  const onSave = budgetCode.slice(budgetCode.indexOf('function openBudgetModal('));
  const body = onSave.slice(0, onSave.indexOf('\n}\n'));
  assert.match(body, /wireTablist\(panel\.querySelector\('\.budget-type-toggle'\),\s*\{[\s\S]{0,200}mode:\s*'select'/, 'die Typwahl haengt nicht an wireTablist({ mode: select })');
  assert.match(body, /attachSegmentIndicator\(panel\.querySelector\('\.budget-type-toggle'\)\)/, 'die Typwahl hat den geteilten Indikator nicht');
  assert.doesNotMatch(body, /#type-(?:expense|income|loan)'\)\??\.addEventListener\('click'/, 'eigene Klick-Handler je Typ-Knopf');
});

test('ein neuer Eintrag hat keine vorbelegte Kategorie, und Speichern verlangt eine (R8 H4, A5 P2-4)', () => {
  const neu = buchungsDialog({ mode: 'create' }).content;
  const select = neu.match(/<select[^>]*id="bm-category"[^>]*>([\s\S]*?)<\/select>/);
  assert.ok(select, 'Kategorie-Auswahl fehlt');
  const options = [...select[1].matchAll(/<option\b([^>]*)>/g)].map((m) => m[1]);
  // fake-dom schreibt ein leeres Attribut nackt (`value` statt `value=""`).
  assert.match(options[0] ?? '', /\bvalue(?:="")?(?=[\s>]|$)/, 'die erste Option ist kein leerer Platzhalter');
  assert.match(options[0], /\bselected\b/, 'neu steht die Auswahl nicht auf dem Platzhalter');
  assert.equal(options.slice(1).filter((o) => /\bselected\b/.test(o)).length, 0,
    'neu ist eine echte Kategorie vorbelegt - wer nur Betrag und Titel tippt, bucht sie still');
  assert.match(select[0], /\brequired\b/, 'die Kategorie ist nicht als Pflichtfeld markiert');
  assert.match(neu, /<div class="form-group js-entry-field" id="bm-subcategory-group" hidden>/,
    'ohne Kategorie steht eine Unterkategorie-Auswahl ohne Sinn im Dialog');

  const bearbeiten = buchungsDialog({ mode: 'edit', entry: { id: 2, title: 'REWE', amount: -40, category: 'food', subcategory: 'groceries', date: '2026-06-03' } }).content;
  assert.match(bearbeiten, /<option value="food" selected>/, 'beim Bearbeiten bleibt die Kategorie des Bestands vorbelegt');
  assert.match(bearbeiten, /<option value="groceries" selected>/, 'beim Bearbeiten bleibt die Unterkategorie vorbelegt');

  const onSave = budgetCode.slice(budgetCode.indexOf('function openBudgetModal('));
  const body = onSave.slice(0, onSave.indexOf('\n}\n'));
  const save = body.slice(body.indexOf("'#bm-save').addEventListener"));
  // Seit R19 stehen die Pruefungen in entryFormErrors und werden alle zugleich
  // gemeldet (reportFieldErrors); der Speicherpfad ruft sie vor dem Schreiben.
  const check = save.search(/reportFieldErrors\(entryFormErrors\(panel/);
  assert.match(budgetCode, /!category && \[panel\.querySelector\('#bm-category'\), t\('budget\.categoryRequired'\)\]/,
    'entryFormErrors prueft die leere Kategorie nicht am Feld');
  assert.ok(check > 0, 'Speichern prueft die leere Kategorie nicht am Feld');
  assert.ok(check < save.indexOf("api.post('/budget'"), 'die Pruefung steht erst nach dem Schreibaufruf');
  // Der Typwechsel darf nicht still die erste Kategorie des anderen Typs setzen.
  const update = body.slice(body.indexOf('const updateCategoryOptions'), body.indexOf('const updateSubcategoryOptions'));
  assert.doesNotMatch(update, /cats\[0\]/, 'der Typwechsel faellt still auf die erste Kategorie zurueck');
});

test('die Unterkategorie steht nach der Kategoriewahl leer, ausser es gibt genau eine (R8 H4-Rest)', () => {
  // Nach Wahl von "Essen" stand die Unterkategorie still auf ihrem ersten
  // Eintrag - dieselbe Klasse wie die vorbelegte Kategorie (H4): wer sie nicht
  // ansieht, bucht sie. Neu: Platzhalter, Pflicht, Pruefung am Feld. Hat die
  // Kategorie genau eine Unterkategorie, gibt es nichts zu entscheiden - sie
  // steht vorgewaehlt. Ohne Unterkategorie gibt es auch keine Pflicht.
  const vorher = budgetUi.state.meta;
  const vorherModal = globalThis.__openModal;
  let letzte = null;
  const meta = {
    expenseCategories: [{ key: 'food', name: 'Essen' }, { key: 'housing', name: 'Wohnen' }, { key: 'misc', name: 'Sonstiges' }],
    incomeCategories: [],
    subcategories: {
      food: [{ key: 'groceries', name: 'Lebensmittel' }, { key: 'restaurant', name: 'Restaurant' }],
      housing: [{ key: 'rent', name: 'Miete' }],
    },
  };
  const dialog = (entry) => {
    const vorherState = { ...budgetUi.state };
    globalThis.__openModal = (o) => { letzte = { ...o, content: mountedMarkup(o) }; };
    Object.assign(budgetUi.state, { month: '2026-06', accounts: [], members: [], budgetMode: 'shared', meta });
    try { budgetUi.openBudgetModal({ mode: 'edit', entry }); } finally { Object.assign(budgetUi.state, vorherState); }
    return letzte.content.match(/<select[^>]*id="bm-subcategory"[^>]*>([\s\S]*?)<\/select>/);
  };
  try {
    budgetUi.state.meta = meta;
    assert.deepEqual(budgetUi.subcategoryChoice('food', ''), { value: '', required: true, placeholder: true },
      'zwei Unterkategorien: keine steht vorgewaehlt, die Wahl ist Pflicht');
    assert.deepEqual(budgetUi.subcategoryChoice('housing', ''), { value: 'rent', required: false, placeholder: false },
      'genau eine Unterkategorie: sie steht vorgewaehlt, ohne Platzhalter');
    assert.deepEqual(budgetUi.subcategoryChoice('misc', ''), { value: '', required: false, placeholder: false },
      'ohne Unterkategorie gibt es nichts zu verlangen');
    assert.deepEqual(budgetUi.subcategoryChoice('food', 'restaurant'), { value: 'restaurant', required: true, placeholder: true },
      'eine gewaehlte Unterkategorie bleibt stehen');
    assert.equal(budgetUi.subcategoryChoice('food', 'rent').value, '', 'eine fremde Unterkategorie faellt auf den Platzhalter');

    // Bearbeiten: der Bestand bleibt vorbelegt; ein Bestand ohne Unterkategorie
    // in einer Kategorie mit mehreren zeigt den Platzhalter statt still der ersten.
    const bestand = dialog({ id: 3, title: 'Pizza', amount: -20, category: 'food', subcategory: 'restaurant', date: '2026-06-03' });
    assert.match(bestand[1], /<option value="restaurant" selected>/, 'beim Bearbeiten bleibt die Unterkategorie des Bestands');
    assert.match(bestand[0], /\brequired\b/, 'bei mehreren Unterkategorien ist die Wahl Pflicht');
    const ohne = dialog({ id: 4, title: 'REWE', amount: -40, category: 'food', subcategory: '', date: '2026-06-03' });
    const opts = [...ohne[1].matchAll(/<option\b([^>]*)>/g)].map((m) => m[1]);
    assert.match(opts[0] ?? '', /value(?:="")? disabled selected/, 'ohne Bestandswert steht der Platzhalter, nicht die erste Unterkategorie');
    assert.equal(opts.filter((o) => /\bselected\b/.test(o)).length, 1);
    const eine = dialog({ id: 5, title: 'Miete', amount: -900, category: 'housing', subcategory: '', date: '2026-06-03' });
    assert.match(eine[1], /^<option value="rent" selected>/, 'genau eine Unterkategorie: ohne Platzhalter vorgewaehlt');
    assert.doesNotMatch(eine[0], /\brequired\b/);
  } finally {
    budgetUi.state.meta = vorher;
    if (vorherModal === undefined) delete globalThis.__openModal; else globalThis.__openModal = vorherModal;
  }

  // Die Kategoriewahl im offenen Dialog laeuft durch dieselbe Regel, und
  // Speichern prueft die leere Pflicht-Unterkategorie vor jedem Schreibaufruf.
  const onSave = budgetCode.slice(budgetCode.indexOf('function openBudgetModal('));
  const body = onSave.slice(0, onSave.indexOf('\n}\n'));
  const update = body.slice(body.indexOf('const updateSubcategoryOptions'), body.indexOf('const addCategory'));
  assert.match(update, /subcategoryChoice\(catSelect\.value/, 'die Kategoriewahl umgeht die Regel');
  assert.doesNotMatch(update, /subcategories\[0\]/, 'die Kategoriewahl setzt still die erste Unterkategorie');
  const save = body.slice(body.indexOf("'#bm-save').addEventListener"));
  // Seit R19 in entryFormErrors, gemeldet zusammen mit allen anderen Fehlern.
  const check = save.search(/reportFieldErrors\(entryFormErrors\(panel/);
  assert.match(budgetCode, /!subcategory && subcategoryChoice\(category\)\.required\s*&& \[panel\.querySelector\('#bm-subcategory'\), t\('budget\.subcategoryRequired'\)\]/,
    'entryFormErrors prueft die leere Pflicht-Unterkategorie nicht am Feld');
  assert.ok(check > 0, 'Speichern prueft die leere Pflicht-Unterkategorie nicht am Feld');
  assert.ok(check < save.indexOf("api.post('/budget'"), 'die Pruefung steht erst nach dem Schreibaufruf');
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
  // Verdrahtung: der Wechsel der Hauptleiste schreibt die Adresse.
  const wire = budgetCode.slice(budgetCode.indexOf("_tablist = wireTablist(_container.querySelector('.budget-tabs')"));
  const onChange = wire.slice(0, wire.indexOf('attachSegmentIndicator'));
  assert.match(onChange, /onChange:\s*changeTab,/, 'die Hauptleiste ruft changeTab()');
  const changeTab = budgetCode.slice(budgetCode.indexOf('async function changeTab('), budgetCode.indexOf('function wireNav()'));
  assert.match(changeTab, /async function changeTab\(id[^\n]*\) \{[^}]*writeTabToUrl\(id\)/, 'der Tabwechsel schreibt nicht in die Adresse');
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

  // Verdrahtung: Loeschen und Undo rechnen, bevor gezeichnet wird.
  const del = budgetCode.slice(budgetCode.indexOf('async function deleteEntry('));
  const delBody = del.slice(0, del.indexOf('\n}\n'));
  const before = delBody.slice(0, delBody.indexOf('scheduleUndoableDelete'));
  assert.match(before, /state\.summary = summaryWith\(state\.summary, \[entry\], -1\)[\s\S]*collapseEntryThenRedraw\(id\)/, 'Loeschen zeichnet die alte Bilanz');
  const restore = delBody.slice(delBody.indexOf('restore:'));
  assert.match(restore, /state\.summary = summaryWith\(state\.summary, \[entry\], 1\)[\s\S]*redrawEntries\(\)/, 'Undo rechnet die Buchung nicht zurueck');
  // Beide zeichnen ueber renderBody() - mit Listenbewegung (utils/list-motion.js).
  assert.match(budgetCode, /function redrawEntries\(\) \{[\s\S]{0,200}redrawList\(body, renderBody,/);
  assert.match(budgetCode, /function collapseEntryThenRedraw\(id\) \{[\s\S]{0,300}redrawEntries\(\); \}\);\n\}/);
  const series = budgetCode.slice(budgetCode.indexOf('async function deleteEntrySeries('));
  const seriesBefore = series.slice(0, series.indexOf('scheduleUndoableDelete'));
  assert.match(seriesBefore, /state\.summary = summaryWith\(state\.summary, removed, -1\)/, 'Serie loeschen zeichnet die alte Bilanz');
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
    loans: s.loans, accountFilterId: s.accountFilterId, activeTab: s.activeTab, budgetMode: s.budgetMode,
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
    Object.assign(s, { accountFilterId: null, entries: [hier, geschwister], summary: bilanz() });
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

/* ROT HIESS JEDE AUSGABE. Punkt, Betrag und jeder Kategoriebalken standen in
 * --color-danger - auf der Uebersicht 23 rote Punkte, 23 rote Betraege und 7
 * rote Balken, und der echte Alarm (Plan ueberschritten, Konto im Minus) hob
 * sich davon nicht mehr ab. Die Regel, die der Guard haelt: Rot steht nur an
 * einem Zustand, der warnt; eine Ausgabe ist kein Zustand. Die Richtung traegt
 * das Vorzeichen aus dem Zahlformat, nicht die Farbe. */
test('Rot steht im Budget nur an einer Warnung, nie an der Ausgabe selbst', () => {
  const WARNING = /(?:negative|over|overdue|danger|error)\b/;
  const red = [...eachRule(budgetCss)].filter((r) => /var\(--color-danger\)/.test(r.body));
  assert.ok(red.length > 0, 'der Scanner findet die Warnregeln nicht mehr - der Guard waere blind');
  for (const r of red) {
    const sel = r.selector.replace(/\s+/g, ' ').trim();
    assert.doesNotMatch(sel, /expense/, `${sel}: eine Ausgabe ist keine Warnung`);
    assert.match(sel, WARNING, `${sel}: Rot ohne Warnzustand im Selektor`);
  }
  const trend = stats.match(/<svg class="chart budget-stats__trend"[\s\S]*?<\/svg>/);
  assert.ok(trend, 'Trend-Diagramm nicht gefunden');
  assert.doesNotMatch(trend[0], /--color-danger/, 'die Ausgabenlinie ist kein Alarm');
  // Die Richtung bleibt lesbar ohne Farbe: das Vorzeichen kommt aus dem Zahlformat.
  assert.match(budget, /amountByRole\(e\.amount, 'flow', \{ currency: accountCurrency\(e\.account_id\) \}\)/, 'Rolle flow, in der Waehrung des Kontos (#2302)');
});

// --------------------------------------------------------
// Suche im Hauptbuch (Re-Critique 2026-09-27, C6)
// --------------------------------------------------------

test('das Hauptbuch hat eine Suche ueber alle Monate, im geteilten Feld', () => {
  // Kanon: das geteilte Feld, verdrahtet ueber wirePageSearch, und die Anfrage
  // geht an den Server (alle Monate), nicht an die Zeilen des Monats.
  assert.match(budget, /renderPageSearch\(\{\s*id: 'budget-ledger-search'/);
  assert.match(budget, /wirePageSearch\(body, \{ id: 'budget-ledger-search', delay: 250, onQuery: runLedgerSearch \}\)/);
  assert.match(budget, /api\.get\(`\/budget\?q=\$\{encodeURIComponent\(query\)\}/);
  // Nach jedem Schreiben laedt der Monat neu - die Treffer muessen mit.
  const load = budget.match(/async function loadMonth\(month\) \{[\s\S]*?\n\}/)[0];
  assert.match(load, /if \(state\.ledgerQuery\) await loadLedgerSearch\(state\.ledgerQuery\)/);
  // Die Breite ist der Token der Kopfsuche, keine Modulbreite.
  const searchCss = readFileSync(new URL('../public/styles/page-search.css', import.meta.url), 'utf8');
  const rule = [...eachRule(searchCss)].find((r) => r.selector.trim() === '.section-toolbar > label.page-search');
  assert.match(rule?.body ?? '', /max-width:\s*var\(--page-search-width\)/);
});

test('die Hauptbuch-Suche steht im Listenkopf und nimmt mobil die Icon-Form (C6)', () => {
  // Als eigene Zeile ueber der Liste kostete das Feld mobil 56px: die erste
  // Buchung stand bei 390x844 auf y=398, der R9-Stand war 342. Im Kopf, neben
  // Titel und Menue, nimmt es unter 768px die Icon-Form der Kopfsuche.
  const head = budget.slice(budget.indexOf('<div class="budget-list-header'), budget.indexOf('<div class="budget-list" id="budget-list">'));
  assert.match(head, /class="budget-list-header section-toolbar"/, 'der Listenkopf ist ein Abschnittskopf mit Suche');
  const search = head.indexOf("id: 'budget-ledger-search'");
  const actions = head.indexOf('budget-list-header__actions');
  assert.ok(search > 0 && search < actions, 'das Feld steht IM Kopf, vor dem Menue');
  assert.doesNotMatch(head, /class="budget-list-search"/, 'keine eigene Suchzeile ueber der Liste');
  const layoutCss = readFileSync(new URL('../public/styles/layout.css', import.meta.url), 'utf8');
  const iconForm = [...eachRule(layoutCss)].find((r) => /\.section-toolbar \.page-search:not\(:focus-within\)/.test(r.selector)
    && /width:\s*var\(--target-base\)/.test(r.body));
  assert.ok(iconForm, 'die Icon-Form der Kopfsuche gilt auch im Abschnittskopf');
  assert.ok(iconForm.at.some((a) => /max-width:\s*767px/.test(a)), 'unter 768px, wie im Seitenkopf');
});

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

test('Kontosaldo gibt nach, aber nie unter seinen Betrag - der Name ellipsiert (Re-Critique 2026-09-28 P1-2, #1774)', () => {
  // 390px: die Saldo-Spalte lief mit `flex: 0 1 auto; min-width: 0` unter den
  // `nowrap`-Betrag, der nach links in den Namen auslief ("Gemeinsames
  // Gi.8.544,47 €", 11px Ueberlappung). Seit #1774 darf sie schrumpfen, damit
  // der Name nicht mitten im Wort bricht ("Housekeepin|g cash") - aber nur bis
  // zur Breite des Betrags: der automatische Mindestwert bleibt, `min-width: 0`
  // (oder `overflow: hidden`) ist verboten, und der Betrag bleibt `nowrap`.
  const regeln = [...eachRule(budgetCss)].filter(({ selector }) => selector.split(',').some((s) => s.trim() === '.budget-account__figures'));
  assert.ok(regeln.length > 0, '.budget-account__figures fehlt');
  for (const { body, at } of regeln) {
    assert.doesNotMatch(body, /(?:^|[;\s])min-width:\s*0/, `${at.join(' ')} .budget-account__figures: min-width:0 laesst den Betrag unter den Saldo laufen`);
    assert.doesNotMatch(body, /overflow(?:-x)?:\s*(?:hidden|clip)/, `${at.join(' ')} .budget-account__figures: overflow kappt den Betrag`);
  }
  const balance = [...eachRule(budgetCss)].find(({ selector, at }) => selector.trim() === '.budget-account__balance' && !at.length);
  assert.match(balance?.body ?? '', /white-space:\s*nowrap/, 'der Betrag bleibt unzerbrechlich - er ist der Mindestwert der Spalte');
  const nameText = [...eachRule(budgetCss)].find(({ selector }) => selector.trim() === '.budget-account__name-text');
  assert.match(nameText.body, /text-overflow:\s*ellipsis/);
  const body = [...eachRule(budgetCss)].find(({ selector }) => selector.trim() === '.budget-account__body');
  assert.match(body.body, /min-width:\s*0/, 'ohne min-width:0 kann der Name nicht ellipsieren');
});

test('Darlehen tragen eine Flaeche wie jede Karte, ohne Hover-Sprung (Re-Critique 2026-09-28 P1-1)', () => {
  // Gemessen: `.budget-loan-card` rgba(0,0,0,0) bis #main-content - die Karte
  // lag als Schatten auf der Buehne, erst :hover machte sie opak.
  const alle = [...eachRule(budgetCss)];
  const karte = alle.find(({ selector, at }) => selector.trim() === '.budget-loan-card' && at.length === 0);
  assert.match(karte.body, /background(?:-color)?:\s*var\(--color-surface\)/, 'Kartenflaeche wie .metric-card');
  assert.match(karte.body, /border-radius:\s*var\(--radius-lg\)/, 'Radius wie .metric-card');
  for (const { selector, body } of alle) {
    if (!/\.budget-loan-card:hover/.test(selector)) continue;
    assert.doesNotMatch(body, /background|transform|border-color/, `${selector}: Hover darf die Karte nicht umfaerben oder bewegen`);
  }
  assert.doesNotMatch(karte.body, /transition:[^;]*border-color/, 'tote border-color-Transition');
  // Die Raten liegen in einem Traeger, nicht nackt auf der Buehne.
  const loan = { id: 1, title: 'Auto', borrower: 'Bank', installment_count: 12, currency: 'EUR', direction: 'borrowed',
    payments: [{ id: 5, installment_number: 1, paid_date: '2033-01-01', amount: 100 }] };
  const html = budgetUi.renderLoanTransactions([loan]);
  assert.match(html, /class="[^"]*\brow-carrier\b[^"]*budget-loan-transactions__list|class="budget-loan-transactions__list[^"]*\brow-carrier\b/,
    'die Ratenliste traegt .row-carrier');
});

/* MOBIL: EINE ZEILE STATT KENNZAHL-WAND (Re-Critique 2026-09-28, A5 P1-3).
 * Gemessen 390x844: erste Abo-Zeile y=478, erste Darlehenskarte y=413, erste
 * Gruppe der Aufteilung y=436 - hinter vier, drei (plus Summenzeile) und drei
 * Kennzahl-Karten. Die Uebersicht hatte die Loesung (balanceGlanceHtml): EINE
 * Zeile, die die Karten aufklappt. Dieselbe Zeile jetzt fuer Abos, Darlehen,
 * Aufteilung; die Darlehen-Summenzeile („2 aktiv · 175.444,93 € offen")
 * wiederholte die Karte RESTSCHULD und entfaellt. */
const { __test: abosGlance } = /** @type {any} */ (await import('../public/pages/subscriptions/index.ts'));
const { __test: splitGlance } = await import('../public/pages/split-expenses/index.ts');

function glanceVorDetails(html, id, controls) {
  const glance = html.indexOf('<div class="row-carrier budget-glance');
  const button = html.match(new RegExp(`<button type="button" class="budget-glance__row budget-glance__balance" id="${id}"\\s*aria-expanded="false" aria-controls="${controls}">`));
  const details = html.search(new RegExp(`class="[^"]*\\bbudget-glance-details\\b[^"]*"[^>]*id="${controls}"|id="${controls}"[^>]*class="[^"]*\\bbudget-glance-details\\b`));
  assert.ok(glance >= 0, `${id}: kein Zeilentraeger`);
  assert.ok(button, `${id}: die Zeile ist ein Aufklapper mit Zustand, der ${controls} steuert`);
  assert.ok(details > glance, `${id}: die Karten warten HINTER der Zeile`);
  return html.slice(details);
}

test('Abos, Darlehen, Aufteilung: EINE Glance-Zeile (R14 P1); Abos und Darlehen seit R24 E2 in jeder Breite, ohne Karten', () => {
  const vorher = { loans: budgetUi.state.loans, filter: budgetUi.state.loanStatusFilter };
  try {
    budgetUi.state.loans = {
      loans: [{ id: 1, status: 'active' }],
      summary: { active_count: 2, remaining_principal: 1000, has_interest: true, remaining_installments: 12, paid_amount: 500 },
    };
    budgetUi.state.loanStatusFilter = 'paid'; // keine sichtbare Karte - hier zaehlt nur der Kopf
    const html = budgetUi.renderLoansPage();
    assert.match(html, /class="row-carrier budget-glance budget-glance--lead budget-glance--everywhere"/, 'Darlehen: die Kurzzeile in jeder Breite');
    assert.doesNotMatch(html, /class="metric-grid|budget-loans-more|aria-controls/, 'Darlehen: keine Karten, nichts aufzuklappen');
    assert.doesNotMatch(html, /budget\.loansSummary|budget-loans__summary/, 'die Summenzeile wiederholte RESTSCHULD und entfaellt');
    assert.match(html, /budget-glance__label">budget\.loanRemainingPrincipal</, 'Leitwert ist die Restschuld');
  } finally {
    Object.assign(budgetUi.state, { loans: vorher.loans, loanStatusFilter: vorher.filter });
  }

  // Mit und ohne Monatsbudget drei Karten (R19: das Budget steht in der Kostenkarte).
  const abosVorher = abosGlance.state.summary;
  abosGlance.state.summary = { active_count: 2, monthly_total: 40, monthly_budget: 100, remaining_budget: 60, base_currency: 'EUR' };
  let abos;
  try { abos = markupOf(abosGlance.renderSummary()); } finally { abosGlance.state.summary = abosVorher; }
  assert.match(abos, /class="row-carrier budget-glance budget-glance--lead budget-glance--everywhere"/, 'Abos: die Kurzzeile in jeder Breite');
  assert.doesNotMatch(abos, /class="metric-grid|metric-card|aria-controls/, 'Abos: keine Karten, nichts aufzuklappen');
  assert.match(abos, /budget-glance__label">subscriptions\.monthlyCost</, 'Leitwert sind die Monatskosten');

  const summary = { html: '' };
  const slot = { html: '' };
  const vorherSplit = { ...splitGlance.state };
  // Aufklappen gibt es seit R22 (D9) nur, wenn die Gruppe in beide Richtungen
  // steht (zwei Waehrungen) - eine einzelne Zahl steht ohne Aufklapper.
  Object.assign(splitGlance.state, {
    groupStatus: 'active', groups: [{ id: 1 }], user: { id: 1 },
    balances: { balances: [{ user_id: 1, net: '12.00', net_minor: 1200, currency: 'EUR' }, { user_id: 1, net: '-5.00', net_minor: -500, currency: 'USD' }] },
    dashboard: { total_owed: [{ amount: 12, currency: 'EUR' }], total_owing: [] }, meta: { currencies: ['EUR'], default_currency: 'EUR' },
  });
  const el = (box) => ({ set innerHTML(v) { box.html = v; }, ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { box.html = nodesMarkup(n); }, insertAdjacentHTML(_p, v) { box.html += v; }, querySelector: () => null });
  try {
    splitGlance.renderSummaryForTest(/** @type {any} */ ({ querySelector: (sel) => (sel === '#split-summary' ? el(summary) : sel === '#split-glance' ? el(slot) : null) }));
  } finally {
    Object.assign(splitGlance.state, vorherSplit);
  }
  const splitHtml = `${slot.html}<section class="metric-grid budget-glance-details" id="split-summary">`;
  glanceVorDetails(splitHtml, 'split-glance-more', 'split-summary');
  assert.match(slot.html, /budget-glance__label">splitExpenses\.youAreOwed</);
  assert.match(splitExpenses, /<section class="metric-grid budget-glance-details" id="split-summary">/, 'Aufteilung: die Kennzahl-Zeile ist der aufklappbare Bereich');

  // CSS: eingeklappt ist der Bereich unter 640px weg, ab 640px bleibt er
  // (panel.css, seit R16 geteilt).
  const rules = [...eachRule(read('../public/styles/panel.css'))];
  assert.equal([...eachRule(budgetCss)].filter((r) => /\.budget-glance(?:__|-details|\b)/.test(r.selector)).length, 0,
    'budget.css fuehrt keine zweite Fassung der Kurzzeile - sie laedt nur im Budget');
  const phone = (r) => r.at.some((a) => /max-width:\s*639px/.test(a));
  assert(rules.some((r) => phone(r) && /display:\s*none/.test(r.body) && /\.budget-glance-details:not\(\.is-expanded\)/.test(r.selector)),
    'unter 640px ist der eingeklappte Bereich weg');
  assert(!rules.some((r) => !phone(r) && /budget-glance-details:not/.test(r.selector)), 'ab 640px bleiben die Karten');
});

/* #1607: OHNE MONATSBUDGET STEHT KEINE BUDGET-KARTE MIT „0".
 * Die Reihe zeigte „Monatsbudget 0,00 €" samt leerem Balken und gleich daneben
 * „Kein Budgetlimit - Unbegrenzt": zwei Karten, die einander widersprechen. Wo
 * kein Budget gesetzt ist, gibt es keine Zahl dafuer; es bleibt die eine Karte,
 * die den Zustand nennt. Drei Karten sind die Grundform der Reihe (panel.css,
 * `--summary-cards` Standard 3), `--quad` gilt nur fuer vier. */
test('R24 E2: die Abo-Kennzahl ist EINE Zeile - Monatskosten, Budgetstand (nur mit Budget) und Jahr; ueber dem Budget der Weg zur Liste', () => {
  const vorher = abosGlance.state.summary;
  try {
    abosGlance.state.summary = { active_count: 1, monthly_total: 12.99, monthly_budget: 0, remaining_budget: 0, base_currency: 'EUR' };
    const ohne = markupOf(abosGlance.renderSummary());
    assert.doesNotMatch(ohne, /subscriptions\.remainingBudget|subscriptions\.overBudget/, 'ohne Budget kein Budgetstand und keine "0"');
    assert.match(ohne, /budget-glance__flow">subscriptions\.yearlyProjection <span class="budget-glance__amount">/, 'die Jahresprognose steht daneben');
    assert.doesNotMatch(ohne, /role="progressbar"|metric-card/);

    abosGlance.state.summary = { active_count: 1, monthly_total: 12.99, monthly_budget: 50, remaining_budget: 37.01, base_currency: 'EUR' };
    const mit = markupOf(abosGlance.renderSummary());
    assert.match(mit, /budget-glance__flow">subscriptions\.remainingBudget <span class="budget-glance__amount">/, 'mit Budget: was bleibt');
    assert.doesNotMatch(mit, /subscriptions-over-budget-action/, 'unter dem Budget kein Weg noetig');

    abosGlance.state.summary = { active_count: 8, monthly_total: 113.6, monthly_budget: 90, remaining_budget: -23.6, base_currency: 'EUR' };
    const ueber = markupOf(abosGlance.renderSummary());
    assert.match(ueber, /budget-glance__flow budget-glance__flow--negative">subscriptions\.overBudget/, 'die Ueberschreitung im Danger-Ton, EINMAL');
    // R24 S13 (S12-F3): die Fussnote stand UNTER der Kurzzeile - das Skelett
    // (82px) kannte sie nicht, die echte Zeile wuchs auf 111px und schob den
    // Listenkopf (Shift 0,0233 mobil, 0,0068 Desktop beim Reiterwechsel). Sie
    // steht jetzt vor den Zeilen der Liste, die sie sortiert: der Kennzahl-Slot
    // ist so hoch wie sein Skelett, und die Fussnote kommt im selben Bild wie
    // die Zeilen, die das Skelett der Liste ersetzen.
    assert.doesNotMatch(ueber, /subscriptions-over-budget/, 'die Kennzahl-Zeile traegt keine Fussnote - sonst waechst sie ueber ihr Skelett');
    assert.match(markupOf(abosGlance.renderOverBudgetNote()), /<p class="subscriptions-over-budget">[^<]*subscriptions\.budgetUsed ?<button type="button" class="subscriptions-over-budget-action" id="subscriptions-over-budget-action">/, 'der Weg "Teuerste zuerst" bleibt');
    abosGlance.state.summary = { active_count: 1, monthly_total: 12.99, monthly_budget: 50, remaining_budget: 37.01, base_currency: 'EUR' };
    assert.equal(markupOf(abosGlance.renderOverBudgetNote()), '', 'unter dem Budget keine Fussnote');
  } finally { abosGlance.state.summary = vorher; }
  // drawContent() stands in shell.ts since the cut (PR 2); read it there, to the end of its body.
  const src = withoutCommentsKeepingLines(read('../public/pages/subscriptions/shell.ts'));
  const drawStart = src.indexOf('function drawContent(');
  const drawEnd = src.indexOf('\n}\n', drawStart);
  assert.ok(drawStart >= 0 && drawEnd > drawStart, 'drawContent() steht in subscriptions/shell.ts');
  const draw = src.slice(drawStart, drawEnd);
  assert.match(draw, /setHtml\(content!?, html`\s*\$\{renderOverBudgetNote\(\)\}\s*<div class="subscriptions-list row-carrier"/,
    'die Fussnote steht im Inhalt der Liste vor den Zeilen und kommt mit ihnen im selben Bild');
});

/* DER KOPF SPRINGT NICHT (Re-Critique 2026-09-28, A5 P2-9). Mobil 162 <-> 135px
 * beim Wechsel zwischen einem Monats-Reiter (Stepper 48px) und einem Reiter
 * mit Periodennotiz (21px): die Tab-Leiste darunter sprang um 27px. Der Slot
 * haelt die Stepper-Hoehe, gleich was er traegt. */
test('Budget-Kopf: der Monats-Slot haelt die Stepper-Hoehe auch mit der Notiz (R14 P1)', () => {
  const slot = [...eachRule(budgetCss)].filter((r) => r.at.length === 0 && /(^|,)\s*\.budget-nav__month\s*(,|$)/.test(r.selector));
  assert.ok(slot.some((r) => /min-(?:block-size|height):\s*var\(--target-base\)/.test(r.body)),
    '.budget-nav__month braucht min-block-size: var(--target-base) - sonst springt die Tab-Leiste');
});

/* DIE SUCHE STEHT IM KOPF DER LISTE, DIE SIE FILTERT (R14 P8, A5 P2-7).
 * Abos trugen eine eigene Werkzeugzeile ueber allem (Suche 448px, mobil ein
 * volles Feld mit abgeschnittenem Platzhalter), die Gruppensuche der
 * Aufteilung eine eigene 48px-Zeile. Jetzt sind beide `.section-toolbar` wie
 * das Hauptbuch: Breite aus --page-search-width, mobil die Icon-Form. */
test('Abos- und Gruppensuche stehen im Listenkopf (.section-toolbar), ohne eigene Modulbreite (R14 P8)', () => {
  const code = withoutHtmlComments(subscriptions);
  const kopf = code.match(/<div class="subscriptions-section-head section-toolbar">([\s\S]*?)<\/div>\s*<div class="subscriptions-active-filters"/);
  assert.ok(kopf, 'Abos: der Listenkopf ist .section-toolbar');
  assert.match(kopf[1], /renderPageSearch\(\{\s*id: 'subscriptions-search'/, 'Abos: die Suche steht im Listenkopf');
  assert.match(kopf[1], /id="subscriptions-list-title"/, 'Abos: Titel und Suche teilen die Zeile');
  assert.doesNotMatch(code, /class="subscriptions-toolbar"/, 'Abos: keine eigene Werkzeugzeile mehr');
  const breite = /(?:^|[;\s{])(?:width|max-width|min-width|flex|flex-basis)\s*:/;
  for (const r of eachRule(subscriptionsCss)) {
    if (/\.subscriptions-search\b/.test(r.selector)) assert.doesNotMatch(r.body, breite, `${r.selector}: Modulbreite der Suche`);
  }
  const gruppen = read('../public/pages/split-expenses/views/groups.ts').match(/<div class="split-panel-head section-toolbar">([\s\S]*?)popoverMenuHtml\(/);
  assert.ok(gruppen, 'Aufteilung: der Gruppenkopf ist .section-toolbar');
  assert.match(gruppen[1], /renderPageSearch\(\{\s*id: 'split-group-search'/, 'Aufteilung: die Suche steht im Gruppenkopf');
  assert.match(withoutHtmlComments(splitRender), /\$\{groupsPanelHead\(embedded\)\}\s*<div class="segmented split-status-filter"/, 'Aufteilung: der Gruppenkopf steht vor dem Statusfilter');
});

/* R14 P11 (A5 P3) / R16 (Bewegung): die Budget-Untertabs wechselten per
 * hartem Schnitt, dann mit einer eigenen CSS-Klasse. Jetzt laeuft der Wechsel
 * ueber den geteilten Helfer swapContent() - nur beim Reiterwechsel, nicht bei
 * jedem Neuaufbau - und das Blaettern ueber swapPeriod(), gerichtet. Die
 * Regeln des Helfers (Tokens, reduzierte Bewegung, Abbruch) haelt test:motion. */
test('Budget: Reiterwechsel und Blaettern tauschen ueber die geteilten Helfer (R16)', () => {
  // Der Reiterwechsel steht seit #1781 als changeTab() vor wireNav().
  const onChange = budget.slice(budget.indexOf('async function changeTab('), budget.indexOf('function wireNav()'));
  assert.match(onChange, /async function changeTab\(id, \{ direction = 0 \} = \{\}\)/, 'die Leiste reicht die Richtung durch');
  assert.match(budget, /_tablist = wireTablist\([^\n]*\{\n\s*activeId: state\.activeTab,\n\s*onChange: changeTab,/, 'und ruft changeTab');
  assert.match(onChange, /swapContent\(_container\.querySelector\('#budget-body'\), renderBody, \{ direction \}\)/, 'der Reiterwechsel blendet in Schrittrichtung');
  // Stepper und "Aktuell" stehen seit #1781 als eigene Funktionen vor wireNav().
  const nav = budget.slice(budget.indexOf('async function stepPeriod('), budget.indexOf('function wireNav()'));
  assert.match(nav, /swapPeriod\(bodyEl\(\), dir, renderBody\)/, 'Berichte: Blaettern ist gerichtet');
  assert.match(nav, /swapPeriod\(bodyEl\(\), dir, \(\) => \{ renderBody\(\); updateLabel\(\); \}\)/, 'Monat: Blaettern ist gerichtet');
  assert.match(nav, /swapPeriod\(bodyEl\(\), back,/, '"Aktuell" kommt aus der Richtung des laufenden Zeitraums');
  assert.doesNotMatch(budget, /markTabEntering/, 'die eigene Einblendung ist weg');
  assert.ok(![...eachRule(budgetCss)].some((r) => /budget-tab-panel--entering/.test(r.selector)), 'und ihre Klasse auch');
});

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
  const code = withoutHtmlComments(stats);
  assert.match(code, /const color = kind === 'expenses' \? categoryColor\(colors, r\.category\) : null;\s*const fillColor = color \? `;--bar-fill:\$\{color\}` : '';/, 'der Balken nimmt die Farbe seiner Kategorie');
  assert.match(code, /budget-bar-row__share/, 'der Balken nennt seinen Anteil');
  assert.doesNotMatch(code, /budget-stats__legend budget-stats__legend--wrap/, 'die Donut-Legende zaehlt nicht alles ein zweites Mal auf');
  const barFill = [...eachRule(budgetCss)].find((r) => r.selector.trim() === '.budget-bar-row__fill');
  assert.match(barFill.body, /display:\s*block/);
  const fill = [...eachRule(budgetCss)].find((r) => r.selector.trim() === '.budget-bar-row__fill--expenses');
  assert.match(fill.body, /background-color:\s*var\(--bar-fill,\s*var\(--module-accent\)\)/);
});

/* EINE ZEILENBEDIENUNG FUER ALLE BUDGET-LISTEN (R14 P8, A5 P2-6). Drei
 * Bedienungen im selben Modul: das Hauptbuch mit dauerhaftem Papierkorb neben
 * dem Betrag, die Abos mit Papierkorb (und Wischen), die Darlehen mit Stift,
 * Papierkorb und Pille. Die EINE Regel jetzt: die Zeile oeffnet ihr Objekt,
 * Loeschen (und Bearbeiten) steht in dessen Blatt, an der Zeile bleibt
 * hoechstens die eine positive Folgeaktion (Verbuchen, Verlaengern, Rate
 * buchen) - die Aktionszahl sinkt, die Sichtbarkeit bleibt (ignore.md). */
test('Budget-Listen: die Zeile oeffnet, Loeschen steht im Blatt, hoechstens eine Folgeaktion (R14 P8)', () => {
  const vorher = { ...budgetUi.state };
  try {
    Object.assign(budgetUi.state, { entries: [zeile()], responsibleFilterId: null, groupByResponsible: false });
    assert.doesNotMatch(budgetUi.renderEntries(), /data-action="delete"/, 'Hauptbuch: kein Papierkorb an der Zeile');
  } finally { Object.assign(budgetUi.state, vorher); }
  const karte = budgetUi.renderLoanCard({
    id: 9, title: 'Autokredit', borrower: 'Bank', direction: 'borrowed', status: 'active',
    total_amount: 6000, remaining_amount: 4000, paid_amount: 2000, paid_installments: 4,
    installment_count: 12, next_due_month: '2026-07', is_settled: 0, payments: [],
  });
  assert.doesNotMatch(karte, /loan-edit|loan-delete/, 'Darlehen: weder Stift noch Papierkorb an der Karte');
  assert.match(karte, /data-action="loan-pay"/, 'die eine Folgeaktion bleibt');
  const code = withoutHtmlComments(budget);
  const bericht = code.slice(code.indexOf('function openLoanReport('), code.indexOf('function loanReportDetails('));
  assert.match(bericht, /id="loan-report-delete"/, 'Loeschen steht im Bericht (dem Blatt des Darlehens)');
  assert.match(bericht, /id="loan-report-edit"/, 'Bearbeiten steht im Bericht');
  const abosCode = withoutHtmlComments(subscriptions);
  const card = abosCode.slice(abosCode.indexOf('function renderCard('), abosCode.indexOf('function wireSubscriptionSwipe('));
  assert.doesNotMatch(card, /rowActionHtml\(\{ icon: 'trash-2'/, 'Abos: kein Papierkorb an der Zeile');
  assert.match(card, /action: 'renew'/, 'Abos: Verlaengern bleibt als Folgeaktion');
  assert.match(abosCode, /id="subscription-delete"/, 'Abos: Loeschen steht im Bearbeiten-Blatt');
});

/* DARLEHEN PER TASTATUR (Re-Critique 2026-09-28 R15 A5 P1-1). Die Karte
 * oeffnete ihren Bericht nur ueber einen Klick-Listener am <article> - ohne
 * tabindex und ohne Rolle. Bearbeiten und Loeschen stehen seit R14 P8 allein
 * in diesem Bericht, also kam Sam per Tastatur und Screenreader an beides nie
 * heran (WCAG 2.1.1). Jetzt ist der Titel ein <button> (Muster
 * `budget-account__main`) mit Chevron, der den Bericht oeffnet; die Karte
 * bleibt per Klick bedienbar. Gemessen am Markup UND an der Verdrahtung, als
 * Programm mit einem Stub-Wurzelknoten statt als Quelltext. */
test('Darlehenskarte: ein fokussierbarer Knopf oeffnet den Bericht, die Karte bleibt klickbar (R15 A5 P1-1)', () => {
  const darlehen = {
    id: 9, title: 'Autokredit <&>', borrower: 'Bank', direction: 'borrowed', status: 'active',
    total_amount: 6000, remaining_amount: 4000, paid_amount: 2000, paid_installments: 4,
    installment_count: 12, next_due_month: '2026-07', is_settled: 0, payments: [],
  };
  const karte = budgetUi.renderLoanCard(darlehen);
  const knopf = karte.match(/<button\b[^>]*class="budget-loan-card__open"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(knopf, 'der Titel ist ein <button class="budget-loan-card__open">');
  assert.match(knopf[0], /type="button"/);
  assert.match(knopf[0], /data-loan-id="9"/);
  assert.match(knopf[0], /aria-haspopup="dialog"/, 'der Knopf sagt an, dass er ein Blatt oeffnet');
  assert.match(knopf[1], /Autokredit &lt;&amp;&gt;/, 'der sichtbare Titel ist der Name des Knopfs, escaped');
  // Seit D6 (Critique 2026-10-16) ohne Chevron: er heisst "navigiert", hier
  // geht ein Blatt auf (aria-haspopup="dialog" sagt es dem Screenreader).
  assert.doesNotMatch(knopf[1], /chevron-right/, 'kein Chevron fuer ein Blatt');
  assert.doesNotMatch(karte, /<div class="budget-loan-card__title">/, 'kein toter Titel neben dem Knopf');

  // Verdrahtung als Programm: ein Stub-Wurzelknoten gibt Knopf und Karte
  // heraus, der Test loest ihre Listener aus und zaehlt, was geoeffnet wird.
  const listener = (el) => (type, fn) => { (el.on[type] ??= []).push(fn); };
  const btn = { dataset: { loanId: '9' }, on: {} };
  btn.addEventListener = listener(btn);
  const card = { dataset: { loanId: '9' }, on: {} };
  card.addEventListener = listener(card);
  const wurzel = {
    querySelectorAll(sel) {
      if (sel === '.budget-loan-card__open[data-loan-id]') return [btn];
      if (sel === '.budget-loan-card[data-loan-id]') return [card];
      return [];
    },
  };
  const vorher = budgetUi.state.loans;
  try {
    budgetUi.state.loans = { loans: [darlehen] };
    const geoeffnet = [];
    budgetUi.wireLoanCards(wurzel, (loan) => geoeffnet.push(loan.id));
    assert.equal(btn.on.click?.length, 1, 'der Knopf hat seinen eigenen Klick (Enter/Leertaste loesen ihn aus)');
    btn.on.click[0]({ target: btn });
    assert.deepEqual(geoeffnet, [9], 'Knopf oeffnet den Bericht');
    const fremderKnopf = { closest: (s) => (/button/.test(s) ? {} : null) };
    const flaeche = { closest: () => null };
    for (const fn of card.on.click ?? []) fn({ target: fremderKnopf });
    assert.deepEqual(geoeffnet, [9], '"Rate buchen" oeffnet den Bericht nicht mit');
    for (const fn of card.on.click ?? []) fn({ target: flaeche });
    assert.deepEqual(geoeffnet, [9, 9], 'die Kartenflaeche bleibt per Klick bedienbar');
  } finally { budgetUi.state.loans = vorher; }

  const code = withoutHtmlComments(budget);
  const wire = code.slice(code.indexOf('function wireLoansPage('), code.indexOf('\n}\n', code.indexOf('function wireLoansPage(')));
  assert.match(wire, /wireLoanCards\(_container\)/, 'die Seite ruft die Verdrahtung wirklich auf');
});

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
// gerenderten Dokument, laeuft aber nicht in der CI; diese drei Tests halten
// dieselbe Regel in `npm test`.

/** Rumpf einer Top-Level-Funktion aus budget.js, ohne Kommentare. */
const budgetFunction = (name) => {
  const code = withoutComments(budget);
  const start = code.search(new RegExp(`\\n(?:async )?function ${name}\\(`));
  assert.notEqual(start, -1, `${name} fehlt in budget.js`);
  const end = code.slice(start + 1).search(/\n(?:async )?function |\nexport /);
  return code.slice(start, end === -1 ? undefined : start + 1 + end);
};

test('#1648: jedes Darlehensfeld steht genau einmal im Quelltext, und beide Dialoge bauen aus derselben Liste', () => {
  const code = withoutComments(budget);
  const counts = new Map();
  for (const [, id] of code.matchAll(/id="(lm-[a-z-]+)"/g)) counts.set(id, (counts.get(id) ?? 0) + 1);
  assert.ok(counts.has('lm-paid') && counts.has('lm-start'), 'Vorbedingung: die Darlehensfelder werden gefunden');
  const doppelt = [...counts].filter(([, n]) => n > 1).map(([id]) => id);
  assert.deepEqual(doppelt, [], 'ein zweimal geschriebenes Feld ist eine zweite Feldliste');

  for (const dialog of ['openBudgetModal', 'openLoanModal']) {
    const body = budgetFunction(dialog);
    assert.match(body, /\$\{loanFormFieldsHtml\(/, `${dialog} baut die Darlehensfelder aus loanFormFieldsHtml()`);
    assert.match(body, /wireLoanFormFields\(panel\)/, `${dialog} verdrahtet sie ueber wireLoanFormFields()`);
    assert.doesNotMatch(body, /wireLoan(?:Direction|Currency|Interest|PaidInstallments)Fields?\(/,
      `${dialog} verdrahtet keinen Teil der Liste an wireLoanFormFields() vorbei`);
  }
});

test('#1648: die Feldliste traegt "Bereits gezahlte Raten" bei der Neuanlage, nicht beim Bearbeiten', () => {
  const neu = markupOf(budgetUi.loanFormFieldsHtml(null, { startMonth: '2026-03' }));
  const ids = [...neu.matchAll(/<(?:input|select|textarea)[^>]*\sid="(lm-[a-z-]+)"/g)].map((m) => m[1]);
  // Dazwischen steht nur der Faelligkeitstag (#1631), der zum Monat gehoert.
  assert.deepEqual(ids.slice(ids.indexOf('lm-start') + 1, ids.indexOf('lm-paid') + 1), ['lm-due-day', 'lm-paid'],
    'unter dem ersten Faelligkeitsmonat und seinem Tag');
  assert.match(neu, /<input\b(?=[^>]*\bid="lm-start")(?=[^>]*\bvalue="2026-03")/, 'der Aufrufer bestimmt die Vorbelegung des Startmonats');

  const bestehend = markupOf(budgetUi.loanFormFieldsHtml(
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
  const html = markupOf(budgetUi.loanFormFieldsHtml(null, { startMonth: '2026-01' }))
    + markupOf(budgetUi.loanFormFieldsHtml({ id: 1, title: 'T', borrower: 'B', total_amount: 100, installment_count: 2, start_month: '2026-01' }, { startMonth: '2026-01' }));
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
  const html = markupOf(budgetUi.loanFormFieldsHtml(null, { startMonth: '2026-01' }));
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
  const atServer = new Set(['entries.js', 'accounts.js', 'categories.js', 'loans.js', 'transfers.js'].flatMap((file) => [...serverReasons(file)]));
  assert.ok(atServer.size >= 55, `zu wenige Gruende gelesen (${atServer.size}) - das Muster greift nicht mehr`);
  for (const probe of ['entry_account_invalid', 'series_end_refused', 'series_start_too_early', 'entry_start_date_invalid', 'account_credit_limit_invalid', 'loan_settled', 'category_exists']) {
    assert.ok(atServer.has(probe), `Vorbedingung: der Leser sieht ${probe}`);
  }
  // Wer welchen Grund liest: der Darlehens-Dialog seine, die Verwaltung der
  // Kategorien ihre (category-manager.js), alles andere diese Seite.
  const loanForm = new Set(budgetUi.LOAN_REFUSALS.keys());
  const READ_BY_CATEGORY_MANAGER = ['category_in_use', 'category_last', 'subcategory_in_use', 'subcategory_last'];
  const manager = read('../public/components/category-manager.js');
  for (const reason of READ_BY_CATEGORY_MANAGER) {
    assert.ok(atServer.has(reason), `${reason} schickt der Server nicht mehr`);
    assert.ok(manager.includes(`'${reason}'`), `${reason} liest die Kategorien-Verwaltung nicht mehr`);
  }
  // "Gibt es nicht mehr" sagt die Verwaltung ueber CASE_MESSAGES (#1909).
  const READ_VIA_CASE_MESSAGES = ['budget_category_not_found', 'budget_subcategory_not_found'];
  const caseMessages = read('../public/utils/friendly-error.js');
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

  // Jedes genannte Feld steht in einem Dialog der Seite.
  const transferDialog = budgetPartSource('dialogs/transfer.ts');
  const { budgetIntervalFieldsHtml } = await import('../public/components/budget-recurrence-fields.js');
  const recurrenceMarkup = budgetIntervalFieldsHtml('bm') + budgetIntervalFieldsHtml('bt');
  for (const [reason, [fields]] of budgetUi.BUDGET_REFUSALS) {
    for (const selector of (fields ?? '').split(',').map((part) => part.trim()).filter(Boolean)) {
      assert.match(selector, /^#(bm|am|cb|bt)-[a-z-]+$/, `${reason}: ${selector}`);
      const markup = (selector.startsWith('#bt-') ? transferDialog : budget) + recurrenceMarkup;
      // Ein Betragsfeld aus dem Baustein (amountFieldHtml) nennt seine id als Option.
      assert.ok(markup.includes(`id="${selector.slice(1)}"`) || markup.includes(`id: '${selector.slice(1)}'`), `${reason}: das Feld ${selector} steht in keinem Dialog`);
    }
  }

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
  // Jeder neue Satz wird auch gebraucht - sonst stuende er nur in den Dateien.
  for (const key of NEW.keys()) assert.ok(budget.includes(`'${key}'`), `${key} benutzt die Seite nicht`);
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

test('#1668: keine Stelle der Budget-Seite schreibt den Satz des Servers in einen Toast', () => {
  // Ohne Kommentare: die Erklaerung, was hier frueher stand, darf es nennen.
  const code = budget.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /showToast\([^;]*err(?:or)?\??\.(?:data\??\.error|message)/, 'ein Toast zeigt den Text des Fehlers');
  assert.doesNotMatch(code, /err(?:or)?\??\.data\??\.error/, 'die Seite liest den Satz des Servers');
  // Die 13 Stellen von damals und der Verbuchen-Dialog laufen ueber eine Funktion.
  const calls = [...code.matchAll(/(?<!function )\bshowBudgetError\(err\b/g)].length;
  // 17 seit R23 (D6): das leere Konto geht mit Rueckgaengig, sein restore meldet ueber showBudgetError.
  assert.equal(calls, 17, `showBudgetError(err, ...) steht ${calls}x`);
  // Die vier Dialogwege, einschliesslich Transfers, geben die Absage ans Feld.
  assert.equal([...code.matchAll(/showBudgetError\(err, \{ panel, fallback: BUDGET_SAVE_FAILED \}\)/g)].length, 4);
});

test('#1668: der Dialog nennt beim Pruefen am Feld, wie viele Raten das Darlehen hat', () => {
  const save = budget.slice(budget.indexOf('async function saveLoanFromPanel('), budget.indexOf('function openLoanModal('));
  assert.ok(save.length > 1000, 'Vorbedingung: saveLoanFromPanel gefunden');
  assert.match(save, /t\('budget\.loanPaidInstallmentsMax', \{ max: installment_count \}\)/, 'ohne Zins: die Ratenanzahl des Formulars');
  assert.match(save, /t\('budget\.loanPaidInstallmentsMax', \{ max: term \}\)/, 'mit Zins: die Laufzeit aus der Vorschau');
  assert.doesNotMatch(save, /loanPaidInstallmentsTooMany/, 'eine Pruefung am Feld sagt noch "zu viele" ohne Zahl');
});

/* R16 (Critique 2026-10-05, P1 mobil): TITEL UND ZEITRAUM TEILEN SICH ZEILE 1.
 * Der Budgetkopf stand mobil auf allen sieben Reitern bei 162px - drei Zeilen,
 * und auf vier Reitern trug die mittlere nur eine Bildunterschrift. Mit
 * `page-toolbar--period-inline` gibt der Titel nach, der Stepper steht am
 * Zeilenende; gemessen 117px auf jedem Reiter. Der Guard haelt die drei
 * Stuecke, ohne die die Zeile wieder aufgeht: die Klasse im Markup, die
 * nachgebende Titelbasis und den Center-Slot ohne volle Zeile. */
test('R16: der Budgetkopf fuehrt den Zeitraum mobil in der Titelzeile', () => {
  assert.match(budget, /<div class="page-toolbar[^"]*\bpage-toolbar--period-inline\b[^"]*\bbudget-nav\b[^"]*">/,
    'der Budgetkopf traegt `page-toolbar--period-inline`');
  // Bis 1023px (R19): auch bei 834px teilen Titel und Zeitraum die Zeile
  // (Kopf 174 -> 129px).
  const mobile = [...eachRule(layoutCss)].filter((r) => r.at.some((a) => /max-width:\s*1023px/.test(a))
    && r.selector.includes('.page-toolbar--period-inline'));
  const of = (tail) => mobile.filter((r) => r.selector.trim().endsWith(tail)).map((r) => r.body).join(';');
  assert.match(of(':not(.page-toolbar--in-group) > .page-toolbar__title'), /flex:\s*1 1 0/,
    'der Titel gibt nach (Basis 0) - mit der Basis der Large-Title-Regel nimmt er die ganze Zeile');
  assert.match(of('> .page-toolbar__center'), /flex:\s*0 0 auto/,
    'der Center-Slot beansprucht keine eigene Zeile und gibt selbst nicht nach');
  // Der Ruecksprung haelt hier keinen Platz frei und nimmt ihn auch nicht vom
  // Titel (R16 Schritt 2b): er liegt durchsichtig UEBER dem Wert, zwischen den
  // Pfeilen. Ein Tipp aufs Monatslabel springt zum laufenden Monat, der Knopf
  // behaelt Namen und Platz in der Tab-Folge, und kein Pfeil bewegt sich (#1200).
  assert.match(of('> .page-toolbar__center > .period-stepper__reset.is-current'), /display:\s*none/);
  const ueber = of('> .page-toolbar__center > .period-stepper__reset');
  assert.match(ueber, /position:\s*absolute/);
  assert.match(ueber, /inset-inline:\s*var\(--target-base\)/, 'zwischen den Pfeilen, nicht darueber');
  assert.match(ueber, /color:\s*transparent/);
  assert.doesNotMatch(ueber, /order:|opacity:|visibility:|display:\s*none/, 'kein Umsortieren, und der Knopf bleibt fokussierbar samt Ring');
  assert.match(of('> .page-toolbar__center > .period-stepper__value--away'), /color:\s*var\(--module-accent\)/,
    'der Wert sagt im Modulton, dass man neben dem laufenden Zeitraum steht');
  assert.equal(mobile.filter((r) => /:has\(> \.page-toolbar__center > \.btn--secondary/.test(r.selector)).length, 0,
    'der Titel verlaesst das Bild nicht mehr, solange der Ruecksprung steht');
  // Das Label traegt die Kurzform des Monats und eine feste Breite.
  assert.match(budget, /lbl\.setAttribute\('data-short', ym \? formatMonthYear\(y, m, \{ month: 'short' \}\)/);
  const label = [...eachRule(budgetCss)].filter((r) => r.at.some((a) => /max-width:\s*767px/.test(a))
    && r.selector.trim() === '.page-toolbar--period-inline .budget-nav__label');
  assert.ok(label.some((r) => /inline-size:/.test(r.body)), 'feste Labelbreite - sonst wandern die Pfeile beim Blaettern');
});

/* R19 (Critique 2026-10-16 P2): EINGEKLAPPT IST DER BUDGETKOPF EINE ZEILE.
 * Bis R19 mass er in jedem Scrollstand 117px (390px): der Titel blieb
 * eingeklappt stehen und hielt Zeile 1 mit dem Stepper offen, die sieben
 * Reiter standen darunter. Jetzt ruecken die Reiter in die Zeile des
 * Zeitraums (Stepper am Ende, wo er stand): 117 -> 65px, bei 834px 129 -> 73. */
test('R19: eingeklappt teilen Reiter und Zeitraum eine Zeile, der Titel weicht aus dem Bild', () => {
  const compact = [...eachRule(layoutCss)].filter((r) => r.at.some((a) => /max-width:\s*1023px/.test(a)));
  const collapsed = (tail) => compact.filter((r) => r.selector.includes('.page-toolbar--period-inline')
    && r.selector.includes('.is-collapsed') && r.selector.trim().endsWith(tail)).map((r) => r.body).join(';');
  assert.match(collapsed('> .page-toolbar__bar'), /flex:\s*1 1 0/, 'die Leiste nimmt den Rest der Zeile');
  assert.match(collapsed('> .page-toolbar__bar'), /order:\s*2/, 'vor dem Stepper ...');
  assert.match(collapsed('> .page-toolbar__center'), /order:\s*3/, '... der am Zeilenende stehen bleibt');
  assert.doesNotMatch(collapsed('> .page-toolbar__title'), /position:\s*static/,
    'der Titel bleibt eingeklappt NICHT stehen - sonst haelt er Zeile 1 offen');
  const period = compact.find((r) => r.selector.trim() === '.page-toolbar--period.page-toolbar--capped.is-collapsed > .page-toolbar__title');
  assert.match(period?.body ?? '', /clip-path:\s*inset\(50%\)/, 'aus dem Bild, nicht aus dem Baum');
  const hides = [...eachRule(budgetCss)].filter((r) => r.at.some((a) => /max-width:\s*1023px/.test(a))
    && r.selector.includes('.budget-nav.page-toolbar--capped.is-collapsed') && /display:\s*none/.test(r.body)).map((r) => r.selector).join(' ');
  assert.match(hides, /budget-nav__month:has\(\.budget-nav__note:not\(\[hidden\]\)\)/, 'eine Notiz statt Stepper weicht eingeklappt');
  assert.match(hides, /> \.budget-scope/, 'ebenso die Wippe Mein Budget / Haushalt');
});

/* #2440, #2443: DER STEPPER RUTSCHT UNTER DEN TITEL, WENN DIE ZEILE BEIDE NICHT
 * TRAEGT. Neben dem 192px breiten Stepper bleiben dem Large Title Breite minus
 * 264px: bei 360px 96px, "Budget" braucht in Roboto 106, in SF Pro 112, und
 * stand als "Bud...". Der Titel bleibt gross (Ulas 2026-11-01), der Zeitraum
 * bekommt eine eigene Zeile. #2440 schaltete fest unter 390px um, ab dort stand
 * der Titel in elf Sprachen gekuerzt; seit #2443 setzt der Kopf die Klasse
 * `budget-nav--period-own-row` nach Messung (watchHeadFit), und die feste
 * Abfrage ist in dieselbe Regel aufgegangen. Ob Chrome so misst, prueft
 * `test:budget-head-fit-browser`. */
test('#2440/#2443: steht der Titel neben dem Stepper nicht ganz, hat der Zeitraum eine eigene Zeile', () => {
  const css = [...eachRule(budgetCss)].map((r) => ({ ...r, selector: r.selector.trim() }));
  const own = css.filter((r) => !r.at.length && /\.budget-nav--period-own-row\b/.test(r.selector));

  const slot = own.find((r) => r.selector.endsWith('> .budget-nav__month:has(> :not([hidden]))'));
  assert.ok(slot, 'die eigene Zeile fehlt');
  assert.match(slot.body, /flex:\s*1 1 100%/, 'der Slot nimmt die ganze Zeile, Titel und Stepper brechen auseinander');
  assert.match(slot.body, /inline-size:\s*auto/, 'auch die Notiz der Reiter ohne Zeitraum: sie erbt sonst die Stepperbreite');
  assert.match(slot.body, /margin-inline:\s*0/, 'kein Rechtsschub aus der Titelzeile');
  // Eingeklappt bleibt der Kopf EINE Zeile (R19), und wo der Slot nichts traegt
  // (Aufteilung), steht keine leere Zeile.
  assert.match(slot.selector, /:not\(\.is-collapsed\)/, 'eingeklappt teilen Reiter und Stepper weiter eine Zeile');

  const label = own.find((r) => r.selector.endsWith(' .budget-nav__label'));
  assert.match(label?.body ?? '', /flex:\s*1 1 0/, 'die Pfeile stehen an den Zeilenenden, ihre Lage haengt nicht am Monat');
  assert.match(label?.selector ?? '', /:not\(\.is-collapsed\)/, 'eingeklappt bleibt die feste Breite der Regel R16');
  const note = own.find((r) => r.selector.endsWith(' .budget-nav__note:not([hidden])'));
  assert.match(note?.body ?? '', /text-align:\s*start/, 'die Notiz steht unter dem Titel, nicht rechts davon');

  // Der Titel bleibt, wie er ist: kein Modul schrumpft ihn auf dem Telefon.
  assert.ok(!own.some((r) => /page-toolbar__title/.test(r.selector)), 'die Regel fasst den Titel nicht an');
  // EIN Ausloeser: neben der Messung keine feste Grenze, die dieselbe Zeile setzt.
  assert.ok(!css.some((r) => r.at.some((a) => /^@container\b/.test(a)) && /budget-nav__month|budget-nav__label/.test(r.selector)),
    'eine feste Breite setzt die eigene Zeile ein zweites Mal');
  assert.doesNotMatch(budgetCss, /@media[^{]*(max-width:\s*3[89]\dpx|width < 390px)/, 'kein Viewport-Breakpoint fuer einen Umbruch des Bauteils');

  // Nur das Budget traegt den Stepper auf dem Telefon NEBEN dem Titel: der
  // Schichtplan fuehrt `--period-inline` erst ab 768px, darunter steht seine
  // Zeile schon fuer sich. Wer das Muster uebernimmt, muss hier vorbei.
  const carriers = pageSourceFiles().filter((f) =>
    /<(?:div|header) class="[^"]*\bpage-toolbar--period-inline\b/.test(read(`../public/pages/${f}`)));
  assert.deepEqual(carriers.sort(), ['budget/index.ts', 'schedule/views/shell.ts'], 'ein neuer Traeger braucht seine eigene Antwort');
  const schedule = [...eachRule(read('../public/styles/schedule.css'))].find((r) => r.at.some((a) => /max-width:\s*767px/.test(a))
    && r.selector.trim().endsWith('> .page-toolbar__center.schedule-nav'));
  assert.match(schedule?.body ?? '', /flex:\s*1 1 100%/, 'der Schichtplan bleibt unter 768px eine eigene Zeile');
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

/* R16 (Critique 2026-10-05, P1 mobil): VERWALTUNG VOR INHALT IN DER AUFTEILUNG.
 * Gemessen 390x844: Gruppen-Panel 284px + Gruppenkopf 197px + Salden 145px,
 * erste Ausgabe y=975. Schmal ist die Gruppenwahl jetzt EINE Zeile, die die
 * Liste aufklappt, und der Gruppenkopf nur noch die Aktionszeile (y=499). */
test('R16 Aufteilung: schmal ist die Gruppenwahl eine Zeile, die die Liste aufklappt', () => {
  const src = pageSource('split-expenses');
  const css = read('../public/styles/split-expenses.css');
  assert.match(src, /<button type="button" class="split-group-switch" id="split-group-switch"\s+aria-expanded="false" aria-controls="split-groups-body">/);
  assert.match(src, /<div class="split-groups-body" id="split-groups-body">[\s\S]*id="split-status-filter"[\s\S]*id="split-groups"/,
    'Suche, Aktiv/Archiviert und die Liste stehen IM aufklappbaren Teil');
  // Ohne aktive Gruppe steht die Liste offen - sonst laegen Leerzustand und „+" hinter einem namenlosen Knopf.
  assert.match(src, /const open = splitState\._groupPickerOpen \|\| !group;/);
  assert.match(src, /btn\.setAttribute\('aria-expanded', String\(open\)\)/);
  const all = [...eachRule(css)].map((r) => ({ ...r, selector: r.selector.trim() }));
  const narrow = all.filter((r) => r.at.some((a) => /@container split-page \(max-width:\s*639px\)/.test(a)));
  const base = all.find((r) => r.at.length === 0 && r.selector === '.split-group-switch');
  assert.match(base?.body ?? '', /display:\s*none/, 'breit steht die Liste als Spalte - die Zeile ist dort ausgeblendet');
  assert.ok(narrow.some((r) => r.selector === '.split-group-switch' && /display:\s*flex/.test(r.body)));
  assert.ok(narrow.some((r) => r.selector === '.split-groups-panel:not(.split-groups-panel--open) > .split-groups-body'
    && /display:\s*none/.test(r.body)), 'zugeklappt ist die Liste aus dem Fluss');
  // Der Gruppenkopf wiederholt den Namen nicht: geclippt, nicht entfernt.
  const clipped = narrow.find((r) => r.selector.includes('.split-group-header .split-group-name'));
  assert.match(clipped?.body ?? '', /clip-path:\s*inset\(50%\)/);
  assert.doesNotMatch(clipped?.body ?? '', /display:\s*none/, 'die Ueberschrift der Gruppe bleibt im Baum');
});

/* R16 Schritt 2 (Critique 2026-10-05, P1 Bausteine): das Budget sprach in
 * seinen Reitern Dialekt. Drei Regeln, je gegen den Stand davor rot gelaufen. */
test('R16 Budget: Gewichte kommen aus den Tokens, ohne !important - und der Betrag hat EIN Gewicht', () => {
  const funde = [];
  for (const file of ['budget.css', 'split-expenses.css', 'subscriptions.css']) {
    for (const rule of eachRule(read(`../public/styles/${file}`))) {
      const w = rule.body.match(/font-weight:\s*([^;]+)/);
      if (!w) continue;
      if (/^\d+/.test(w[1].trim()) || /!important/.test(w[1])) funde.push(`${file}: ${rule.selector.trim()} { font-weight: ${w[1].trim()} }`);
    }
  }
  assert.deepStrictEqual(funde, [], 'Gewicht als Literal oder mit !important');

  const body = (file, sel) => [...eachRule(read(`../public/styles/${file}`))]
    .filter((r) => r.selector.split(',').map((s) => s.trim()).includes(sel)).map((r) => r.body).join(';');
  for (const [file, sel] of [
    ['budget.css', '.budget-entry__amount'],
    ['budget.css', '.budget-account__balance'],
    ['budget.css', '.budget-plan-row__amounts strong'],
    ['split-expenses.css', '.split-expense__amount'],
    // R21 S9b (a4): der Kaufpreis im Inventar stand regulaer und sekundaer.
    ['inventory.css', '.inventory-row__value'],
  ]) {
    assert.match(body(file, sel), /font-weight:\s*var\(--font-weight-semibold\)/, `${sel}: ein Betrag steht semibold`);
  }
  assert.doesNotMatch(body('inventory.css', '.inventory-row__value'), /(?:^|;)\s*color:\s*var\(--color-text-secondary\)/,
    'der Kaufpreis steht in Textfarbe wie jeder Betrag');
});

test('R16 Budget: "Darlehenstransaktionen" ist eine Ueberschrift auf der Buehne, kein div', () => {
  const src = pageSource('budget');
  assert.match(src, /<h2 class="budget-loan-transactions__title u-section-title">\$\{t\('budget\.loanTransactions'\)\}<\/h2>/);
  assert.doesNotMatch(src, /<div class="budget-loan-transactions__title"/);
});

test('R16 Aufteilung: null ist weder Gewinn noch Schuld - der Ton haengt am Betrag', () => {
  const src = pageSource('split-expenses');
  // Seit R22 (D9) EINE Kartenform: der Ton haengt an der Richtung der Zahl,
  // "Du bekommst" mit Betrag gruen, Schuld und "Ausgeglichen" in Textfarbe.
  assert.match(src, /class="metric-card\$\{tone === 'positive' \? ' metric-card--positive' : ''\}"/);
  assert.match(src, /card\(inGroup\('splitExpenses\.youOwe', 'splitExpenses\.youOweInGroup'\), owingText, 'neutral'\)/);
  assert.doesNotMatch(src, /class="metric-card metric-card--(?:positive|negative)">\s*<div class="metric-card__label">\$\{t\('splitExpenses\.you/);
});

/* R16 Schritt 2b - EIN ZEITRAUM-KOPF (Critique 2026-10-05, P1 Bausteine): fuenf
 * Module bauten den Stepper je selbst, vier kopierten die Reset-Regel, der
 * Schichtplan hatte sie nicht. Verhalten am Baustein, nicht am Quelltext.
 * Gegen den Stand davor rot gelaufen (Baustein fehlte). */
test('R16: der Zeitraum-Stepper ist ein Baustein - Reihenfolge, Namen, Reset-Regel', async () => {
  const { periodStepperHtml, syncPeriodReset } = await import('../public/utils/period-stepper.js');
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

test('R16: Kalender, Essensplan, Budget, Haushaltshilfe und Schichtplan bauen ihren Stepper nicht selbst', () => {
  const seiten = { calendar: 4, meals: 4, budget: 4, housekeeping: 4, schedule: 4 };
  for (const name of Object.keys(seiten)) {
    const src = withoutHtmlComments(withoutComments(name === 'calendar' || name === 'housekeeping' ? pageSource(name) : name === 'meals' ? pageSource('meals') : name === 'budget' || name === 'schedule' ? pageSource(name) : read(`../public/pages/${name}.js`)));
    assert.match(src, /import \{ periodStepperHtml(?:, syncPeriodReset)?(?:, swapPeriod)?(?:, periodArrowKeys)?(?:, wirePeriodArrowKeys)? \} from '\/utils\/period-stepper\.js';/, `${name}.js nimmt den Baustein`);
    assert.match(src, /periodStepperHtml\(\{\s*prev: \{[^}]*label:[\s\S]*?value: \{[\s\S]*?next: \{[^}]*label:[\s\S]*?reset: \{/, `${name}.js: prev, value, next, reset`);
    assert.doesNotMatch(src, /classList\.toggle\('is-current'/, `${name}.js fuehrt keine eigene Fassung der Reset-Regel`);
    assert.doesNotMatch(src, /\.inert = isCurrent/, `${name}.js setzt inert nicht selbst`);
  }
});

// Critique 2026-10-05 (R16): bei 390px waren vier von sechs Kontonamen gekappt
// ("Gemeinsames Gi..."): 118px Namensspalte, einzeilig mit Ellipse. Der Name
// ist die Identitaet der Zeile; er darf auf zwei Zeilen umbrechen. Der Saldo
// daneben bleibt unzerbrechlich (Re-Critique 2026-09-28 P1-2).
test('R16: ein Kontoname bricht auf zwei Zeilen um, statt gekappt zu werden', () => {
  const rule = [...eachRule(budgetCss)].find((r) => r.selector.trim() === '.budget-account__name-text' && !r.at.length);
  assert.ok(rule, 'die Regel ist nicht auffindbar - der Guard misst dann nichts');
  assert.match(rule.body, /-webkit-line-clamp:\s*2/);
  assert.doesNotMatch(rule.body, /white-space:\s*nowrap/, 'einzeilig mit Ellipse war der Befund');
  assert.match(rule.body, /overflow-wrap:\s*anywhere/, 'ein langes Wort ohne Leerzeichen laeuft sonst unter den Saldo');
  // #1774: "Wertpapierde-pot" - ohne Grenze trennt `hyphens: auto` in der
  // schmalen Spalte zwei Zeichen vor dem Ende. Dieselbe Grenze wie die
  // Textbloecke in layout.css.
  assert.match(rule.body, /hyphens:\s*auto/);
  assert.match(rule.body, /hyphenate-limit-chars:\s*6 4 4/, 'ohne Grenze steht "Wertpapierde-pot" statt "Wertpapier-depot"');
  const figures = [...eachRule(budgetCss)].find((r) => r.selector.trim() === '.budget-account__figures' && !r.at.length);
  assert.match(figures?.body ?? '', /flex:\s*0 1 auto/, 'die Saldo-Spalte gibt vor dem Namen nach (der Name bricht sonst mitten im Wort)');
  assert.doesNotMatch(figures?.body ?? '', /min-width:\s*0/, 'aber nie unter den Betrag');
});

// --------------------------------------------------------
// Faelligkeitstag am Darlehen (#1631)
// --------------------------------------------------------

const { setDisplayTimeZone } = await import('../public/shared/timezone.js');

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
  const neu = markupOf(budgetUi.loanFormFieldsHtml(null, { startMonth: '2026-03' }));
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

  const bestehend = markupOf(budgetUi.loanFormFieldsHtml(
    { id: 1, title: 'Auto', borrower: 'Bank', total_amount: 1200, installment_count: 12, start_month: '2025-01', due_day: 27 },
    { startMonth: '2026-03' },
  ));
  assert.match(bestehend, /id="lm-due-day"[^>]*value="27"/, 'Bearbeiten zeigt den gespeicherten Tag');
});

test('Budget 2c: Bearbeiten zeigt Richtung und Gegenueber des gespeicherten Darlehens', () => {
  const geliehen = markupOf(budgetUi.loanFormFieldsHtml(
    { id: 2, title: 'Auto', borrower: 'Hausbank', direction: 'borrowed', total_amount: 1200, installment_count: 12, start_month: '2025-01' },
    { startMonth: '2026-03' },
  ));
  assert.match(geliehen, /<input [^>]*id="lm-borrower"[^>]*value="Hausbank"/, 'das Gegenueber steht im Feld');
  assert.match(geliehen, /<option value="borrowed" selected>/, 'die Richtung "geliehen" ist gewaehlt');
  assert.doesNotMatch(geliehen, /<option value="lent" selected>/);

  const verliehen = markupOf(budgetUi.loanFormFieldsHtml(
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
  const barRowRule = [...eachRule(budgetCss)].find(
    (rule) => rule.at.length === 0 && rule.selector.trim() === '.budget-bar-row'
  );
  assert.ok(barRowRule, 'Budget bar row styles exist');
  assert.doesNotMatch(barRowRule.body, /min-block-size|background:|transition:/, 'Vergleichszeilen sind keine Knoepfe');
  const buttonRule = [...eachRule(budgetCss)].find(
    (rule) => rule.at.length === 0 && rule.selector.trim() === 'button.budget-bar-row'
  );
  assert.ok(buttonRule, 'Die Knopf-Variante der Balkenzeile hat eigene Regeln');
  assert.match(buttonRule.body, /min-block-size:\s*var\(--target-base\)/);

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
  const { sharePercent } = await import('../public/utils/money.js');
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

  // Die Statistik rechnet nicht mehr selbst.
  const code = withoutHtmlComments(stats);
  assert.match(code, /import \{[^}]*\bsharePercent\b[^}]*\} from '\/utils\/money\.js'/, 'die Statistik nimmt dieselbe Funktion');
  assert.match(code, /sharePercent\(r\.amount, absTotal\)/);
  assert.doesNotMatch(code, /Math\.round\(\(Math\.abs\(r\.amount\) \/ absTotal\)/, 'keine zweite Prozentrechnung in der Statistik');
  assert.doesNotMatch(withoutHtmlComments(budget), /function sharePercent/, 'keine zweite Kopie in der Uebersicht');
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

test('Anteil hinter dem Betrag: die Bahn behaelt ihre Hoehe, es gibt keine Regel fuer Text darin', () => {
  const rules = [...eachRule(budgetCss)];
  // Seit R23 teilt die Abo-Aufteilung die Regel der Bahn (Selektorliste).
  const track = rules.find((r) => r.at.length === 0 && r.selector.split(',').map((x) => x.trim()).includes('.budget-bar-row__track') && /height:/.test(r.body));
  assert.match(track.body, /height:\s*var\(--space-2\)/);
  assert.equal(rules.some((r) => /__pct\b/.test(r.selector)), false, 'kein Anteil mitten in der Bahn');
  const share = rules.find((r) => r.selector.trim() === '.budget-bar-row__share');
  assert.ok(share, 'der Anteil traegt die Regel der Statistik');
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

test('R17/E4: zwei Abschnitte mit Titel, "Geplant" eingeklappt auf drei Zeilen', () => {
  const vorher = { ...budgetUi.state };
  const geplant = [6, 5, 4, 3, 2].map((tag) => zeile({ id: 100 + tag, title: `Serie ${tag}`, date: `2999-01-0${tag}` }));
  const gebucht = [zeile({ id: 1, title: 'Einkauf', date: '2000-01-03' }), zeile({ id: 2, title: 'Miete', date: '2000-01-01' })];
  try {
    Object.assign(budgetUi.state, {
      month: '2000-01', entries: [...geplant, ...gebucht], responsibleFilterId: null, groupByResponsible: false,
      ledgerQuery: '', ledgerResults: null, plannedExpandedMonth: null,
    });
    const html = budgetUi.renderEntries();
    const abschnitte = [...html.matchAll(/<section [^>]*class="budget-ledger-section ([^"]*)"/g)].map((m) => m[1].trim());
    assert.deepEqual(abschnitte, ['budget-ledger-section--planned', 'budget-ledger-section--booked'], 'erst Geplant, dann Gebucht');
    // R17: eine Stufe unter dem Abschnittstitel „Transaktionen" (`u-compact`, 17 statt 20px) -
    // zwei gleich grosse Ueberschriften standen 17px uebereinander.
    // fake-dom verwirft den Leerzeichen-Textknoten hinter der Bindung (test/lit-markup.js, GRENZEN); der Browser behaelt ihn.
    assert.match(html, /<h3 class="u-section-title u-compact budget-ledger-section__title" id="budget-planned-title">budget\.plannedTitle ?<span class="budget-ledger-section__count">· 5<\/span><\/h3>/);
    assert.match(html, /<h3 class="u-section-title u-compact budget-ledger-section__title" id="budget-booked-title">budget\.bookedTitle<\/h3>/);
    assert.match(readFileSync(new URL('../public/styles/typography.css', import.meta.url), 'utf8'),
      /\.u-section-title\.u-compact\s*\{\s*font-size:\s*var\(--type-card-title\);/);

    const [planned, booked] = html.split('budget-ledger-section--booked');
    const reihen = [...planned.matchAll(/class="list-row budget-entry([^"]*)" data-id="(\d+)"/g)];
    assert.deepEqual(reihen.map((m) => Number(m[2])), [102, 103, 104, 105, 106], 'das Naechste zuerst');
    assert.deepEqual(reihen.map((m) => /budget-entry--more/.test(m[1])), [false, false, false, true, true],
      `die ersten ${budgetUi.PLANNED_PREVIEW_ROWS} stehen, der Rest wartet hinter dem Knopf`);
    // Reihenfolge frei: lit setzt das gebundene aria-expanded hinter die statischen Attribute.
    assert.match(planned, /<button (?=[^>]*data-action="toggle-planned")(?=[^>]*aria-expanded="false")(?=[^>]*aria-controls="budget-planned-rows")/);
    assert.match(planned, /budget\.showAllPlanned\{(?:&quot;|")count(?:&quot;|"):5\}/, 'der Knopf nennt, wie viele es sind');
    assert.deepEqual([...booked.matchAll(/data-id="(\d+)"/g)].map((m) => Number(m[1])), [1, 2], 'Gebucht in der Reihenfolge der Liste');
    assert.doesNotMatch(booked, /budget-entry--more|toggle-planned/);

    // Aufgeklappt gilt fuer DIESEN Monat, nicht fuer den naechsten.
    budgetUi.state.plannedExpandedMonth = '2000-01';
    assert.match(budgetUi.renderEntries(), /budget-ledger-section--planned is-expanded"[\s\S]*aria-expanded="true"/);
    budgetUi.state.plannedExpandedMonth = '1999-12';
    assert.doesNotMatch(budgetUi.renderEntries(), /is-expanded/);

    // Drei oder weniger: kein Knopf, nichts versteckt.
    budgetUi.state.entries = [...geplant.slice(0, 3), ...gebucht];
    const wenig = budgetUi.renderEntries();
    assert.doesNotMatch(wenig, /toggle-planned|budget-entry--more/);

    // Einer mehr als die Vorschau: schon EIN versteckter Eintrag braucht den Knopf.
    budgetUi.state.entries = [...geplant.slice(0, budgetUi.PLANNED_PREVIEW_ROWS + 1), ...gebucht];
    const einer = budgetUi.renderEntries();
    assert.match(einer, /data-action="toggle-planned"/, 'ein versteckter Eintrag hat einen Knopf');
    assert.equal((einer.match(/budget-entry--more/g) ?? []).length, 1);

    // Ohne Geplantes bleibt es EINE Liste ohne Zwischentitel.
    budgetUi.state.entries = gebucht;
    assert.doesNotMatch(budgetUi.renderEntries(), /budget-ledger-section/, 'vergangener Monat: kein einzelner Abschnitt "Gebucht"');
  } finally { Object.assign(budgetUi.state, vorher); }

  // Ein Prognose-Monat ist ganz geplant: dort sagt es der Titel der Bilanz.
  try {
    Object.assign(budgetUi.state, { month: '2999-01', entries: geplant, responsibleFilterId: null, groupByResponsible: false, ledgerQuery: '', ledgerResults: null });
    assert.doesNotMatch(budgetUi.renderEntries(), /budget-ledger-section/);
  } finally { Object.assign(budgetUi.state, vorher); }
});

test('R17/E4: der Aufklapper schaltet ohne Neuaufbau, auch bei Nur-lesen; geplante Betraege stehen sekundaer', () => {
  const klassen = new Set(['budget-ledger-section', 'budget-ledger-section--planned']);
  const label = { textContent: '' };
  const section = {
    classList: { contains: (c) => klassen.has(c), toggle: (c, an) => (an ? klassen.add(c) : klassen.delete(c)) },
    querySelectorAll: () => ({ length: 7 }),
  };
  const attrs = {};
  const knopf = {
    closest: (sel) => (sel === '.budget-ledger-section--planned' ? section : null),
    setAttribute: (k, v) => { attrs[k] = v; },
    querySelector: () => label,
  };
  const vorher = { ...budgetUi.state };
  try {
    Object.assign(budgetUi.state, { month: '2000-01', plannedExpandedMonth: null });
    budgetUi.togglePlanned(knopf);
    assert.ok(klassen.has('is-expanded'));
    assert.equal(attrs['aria-expanded'], 'true');
    assert.equal(label.textContent, 'budget.showFewerCategories');
    assert.equal(budgetUi.state.plannedExpandedMonth, '2000-01', 'der Zustand haengt am Monat');
    budgetUi.togglePlanned(knopf);
    assert.ok(!klassen.has('is-expanded'));
    assert.equal(attrs['aria-expanded'], 'false');
    assert.equal(label.textContent, 'budget.showAllPlanned{"count":7}');
    assert.equal(budgetUi.state.plannedExpandedMonth, null);
  } finally { Object.assign(budgetUi.state, vorher); }

  assert.match(budget, /const READ_SAFE_ACTIONS = new Set\(\['loan-filter', 'toggle-planned', 'toggle-loan-payments'\]\)/, 'aufklappen liest nur (R20: auch die Raten)');
  assert.match(budget, /closest\('\[data-action="toggle-planned"\]'\);\s*\n\s*if \(plannedBtn\) \{ togglePlanned\(plannedBtn\); return; \}/,
    'der Klick laeuft ueber die Delegation der Liste');

  const rules = [...eachRule(budgetCss)];
  const regel = (sel) => rules.find((r) => r.selector.trim() === sel);
  assert.match(regel('.budget-ledger-section--planned:not(.is-expanded) .budget-entry--more')?.body ?? '', /display:\s*none/);
  assert.match(regel('.budget-ledger-section--planned .budget-entry__amount')?.body ?? '', /color:\s*var\(--color-text-secondary\)/,
    'ein geplanter Betrag ist noch keine Tatsache');
  // Die Huelle gibt Flaeche und Trennlinien an die Abschnitte ab - der Titel
  // steht auf der Buehne, nicht in einer Karte.
  assert.match(regel('.budget-list:has(> .budget-ledger-section)')?.body ?? '', /background:\s*none[\s\S]*box-shadow:\s*none/);
  assert.match(regel('.budget-ledger-section__rows')?.body ?? '', /box-shadow:\s*var\(--shadow-sm\)/);
  // Listenbewegung und Monats-Wisch (R17, Schritt 2) haengen an diesen beiden.
  assert.match(budget, /const BUDGET_ENTRY = '#budget-list \.budget-entry\[data-id\]';/);
  assert.match(budget, /class="budget-list" id="budget-list"/);
});

// ---------------------------------------------------------------------------
// Entscheidung R17 (E5): die Kurzzeile gehoert der gewaehlten Gruppe
// ---------------------------------------------------------------------------

/* Oben stand die Summe ueber alle Gruppen ("Du schuldest 196,14 €") direkt
 * ueber dem Saldo der Gruppe ("Linda schuldet Alex 24,14 €"): zwei Zahlen fuer
 * scheinbar dieselbe Frage. */
test('R17/E5: Kurzzeile und Karten zeigen den Saldo der GEWAEHLTEN Gruppe, die Summe aller steht in der Gruppenwahl', () => {
  const saldo = splitGlance.ownGroupBalance;
  const balances = [
    { currency: 'EUR', user_id: 1, net_minor: 2414, net: '24.14' },
    { currency: 'EUR', user_id: 2, net_minor: -2414, net: '-24.14' },
    { currency: 'USD', user_id: 2, net_minor: 500, net: '5.00' },
    { currency: 'CHF', user_id: 2, net_minor: 0, net: '0.00' },
  ];
  assert.deepEqual(saldo(balances, 2), { owed: [{ amount: '5.00', currency: 'USD' }], owing: [{ amount: '24.14', currency: 'EUR' }] },
    'positiv bekommt man, negativ schuldet man - je Waehrung, ohne Vorzeichen, null zaehlt nicht');
  assert.deepEqual(saldo(balances, 1), { owed: [{ amount: '24.14', currency: 'EUR' }], owing: [] });
  assert.deepEqual(saldo(balances, 9), { owed: [], owing: [] }, 'ohne Saldo in der Gruppe: ausgeglichen');
  assert.deepEqual(saldo(balances, null), { owed: [], owing: [] });

  const boxen = { summary: { html: '' }, glance: { html: '' }, total: { html: '', hidden: true } };
  const el = (box) => ({
    ownerDocument: litDocument, replaceChildren(/** @type {unknown[]} */ ...n) { box.html = nodesMarkup(n); }, insertAdjacentHTML(_p, v) { box.html += v; }, querySelector: () => null,
    set hidden(v) { box.hidden = v; }, get hidden() { return box.hidden; },
  });
  const container = { querySelector: (sel) => ({ '#split-summary': el(boxen.summary), '#split-glance': el(boxen.glance), '#split-groups-total': el(boxen.total) }[sel] ?? null) };
  const vorher = { ...splitGlance.state };
  try {
    Object.assign(splitGlance.state, {
      groupStatus: 'active', groups: [{ id: 1 }, { id: 2 }], user: { id: 2 },
      // Alle Gruppen zusammen: 196,14 € Schulden. In der gewaehlten Gruppe: 24,14 €.
      dashboard: { total_owed: [], total_owing: [{ amount: '196.14', currency: 'EUR' }] },
      balances: { balances: balances.slice(0, 2), simplified_debts: [] },
      meta: { currencies: ['EUR'], default_currency: 'EUR' },
    });
    splitGlance.renderSummaryForTest(/** @type {any} */ (container));
    assert.match(boxen.glance.html, /24,14/, 'die Kurzzeile nennt den Saldo der Gruppe');
    assert.doesNotMatch(boxen.glance.html, /196,14/, 'nicht die Summe aller Gruppen');
    // D8 (Critique R21): eine Schuld in der Gruppe ist kein Alarm - Textfarbe.
    assert.match(boxen.summary.html, /<div class="metric-card">\s*<div class="metric-card__label">splitExpenses\.youOwe<\/div>\s*<div class="metric-card__value">24,14/);
    assert.doesNotMatch(boxen.summary.html, /196,14/);
    assert.equal(boxen.total.hidden, false);
    assert.match(boxen.total.html, /splitExpenses\.allGroups<\/span>[\s\S]*splitExpenses\.youOwe ?<strong>196,14/, 'die Summe ueber alle Gruppen steht in der Gruppenwahl');

    // Im Archiv zaehlen die Summen des Servers nicht mit: die Zeile faellt.
    splitGlance.state.groupStatus = 'archived';
    splitGlance.renderSummaryForTest(/** @type {any} */ (container));
    assert.equal(boxen.total.hidden, true);
  } finally {
    Object.assign(splitGlance.state, vorher);
  }
  assert.match(splitExpenses, /<p class="split-groups-total" id="split-groups-total" hidden><\/p>\s*<div class="split-groups" id="split-groups"><\/div>/,
    'die Zeile steht in der Gruppenwahl, ueber der Liste');
});

test('R17/E5: "Ausgleichen" steht in der Salden-Zeile; schmal tritt der Gruppenkopf zurueck', () => {
  const main = splitExpenses.slice(splitExpenses.indexOf('function drawMain('), splitExpenses.indexOf('// So viele Namen stehen'));
  const kopf = main.slice(main.indexOf('<div class="split-header-actions">'), main.indexOf('<div class="split-content-grid">'));
  assert.doesNotMatch(kopf, /split-settle/, 'im Gruppenkopf steht "Ausgleichen" nicht mehr');
  assert.match(main, /const balanceActions = canAct \? html`\s*<div class="split-section-actions">\s*<button class="btn btn--secondary btn--sm" id="split-settle">[\s\S]*?\$\{groupToolsTrigger\(\)\}/,
    'die Salden-Zeile traegt "Ausgleichen" und den schmalen Ausloeser des Werkzeugmenues');
  // Seit R24 faellt der Abschnitt, wenn die eine eigene Schuld als Kennzahl
  // steht (foldedDebt, S10-F6) - "Ausgleichen" bleibt als Zeile ohne Titel.
  assert.match(main, /\$\{foldedDebt\(\) \? \(balanceActions !== nothing \? html`[\s\S]*?split-section--folded[\s\S]*?\$\{balanceActions\}/);
  assert.match(main, /<span>\$\{t\('splitExpenses\.simplified'\)\}<\/span>\s*<\/div>\$\{balanceActions\}/);
  assert.match(main, /const canAct = !ro && !archived;/, 'nur wer handeln darf, in einer aktiven Gruppe');
  assert.match(main, /class="split-group-header\$\{toolsOnly \? ' split-group-header--tools-only' : ''\}"/);

  // EIN Menue, zwei Ausloeser: die ids im Menue bleiben einmalig.
  const trigger = markupOf(splitGlance.groupToolsTrigger());
  assert.match(trigger, /popovertarget="split-group-tools-menu"/);
  assert.doesNotMatch(trigger, /id="/, 'der Ausloeser traegt keine id - es gibt ihn zweimal');
  assert.equal((markupOf(splitGlance.groupToolsMenu()).match(/id="split-group-tools-menu"/g) ?? []).length, 1);
  const popover = read('../public/utils/popover-menu.js');
  assert.match(popover, /const trigger = triggerOf\(panel\.id\);/, 'das Menue richtet sich am SICHTBAREN Ausloeser aus');
  assert.match(popover, /all\.find\(\(el\) => \(typeof el\.getClientRects === 'function' \? el\.getClientRects\(\)\.length > 0 : false\)\) \?\? all\[0\]/);

  const rules = [...eachRule(splitCss)];
  const schmal = (r) => r.at.some((a) => /split-page \(max-width:\s*639px\)/.test(a));
  const find = (sel, pred = () => true) => rules.find((r) => r.selector.trim() === sel && pred(r));
  assert.match(find('.split-section-actions .split-group-tools', (r) => r.at.length === 0)?.body ?? '', /display:\s*none/, 'breit steht der Ausloeser im Gruppenkopf');
  assert.match(find('.split-section-actions .split-group-tools', schmal)?.body ?? '', /display:\s*inline-flex/, 'schmal der in der Salden-Zeile');
  assert.match(find('.split-group-header--tools-only', schmal)?.body ?? '', /position:\s*absolute[\s\S]*clip-path/,
    'schmal bleibt der Kopf im Baum und tritt aus dem Bild');
  assert.match(find('.split-group-header--tools-only .split-header-actions', schmal)?.body ?? '', /display:\s*none/, 'sein Ausloeser ist dann kein Tab-Stopp');
  // R17: der Zusatz („vereinfachte Schulden") brach NEBEN dem Knopf in der 300px-Spalte auf zwei
  // Zeilen (Kopf 77 statt 44px). Die Huelle loest sich auf; Titel und Knopf teilen Zeile 1, der
  // Zusatz nimmt Zeile 2 ueber die ganze Breite.
  assert.match(find('.split-section-head__lead')?.body ?? '', /display:\s*contents/);
  assert.match(find('.split-section-head__lead > .split-section-title')?.body ?? '', /flex:\s*1 1 0/, 'der Titel teilt die Zeile mit dem Knopf');
  const zusatz = find('.split-section-head__lead > span')?.body ?? '';
  assert.match(zusatz, /flex:\s*1 0 100%/, 'der Zusatz bekommt die ganze Zeile - kein Umbruch mitten im Ausdruck');
  assert.match(zusatz, /order:\s*1/, 'unter Titel UND Knopf');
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

  const fn = stats.slice(stats.indexOf('function renderTrendChart()'), stats.indexOf('/** Die Flaeche des Verlaufs'));
  assert.match(fn, /futureStartIndex\(s\.map\(\(p\) => p\.period\), todayKey\(\)\)/, 'heute ist der Tag der Haushaltszone (todayKey)');
  assert.match(fn, /cumulative \? futureStartIndex/, 'nur die aufsummierte Tageskurve - das Jahr vergleicht Monate');
  assert.equal(fn.match(/class="budget-stats__line budget-stats__line--(?:income|expense) budget-stats__future"/g)?.length, 2, 'beide Serien laufen ab heute punktiert weiter');
  assert.match(fn, /points\(incomes, 0, lastPast\)[\s\S]*points\(expenses, 0, lastPast\)/, 'die gebuchte Kurve endet heute');
  assert.match(fn, /points\(incomes, todayIndex\)/, 'die Zukunft beginnt am selben Punkt - keine Luecke in der Linie');
  assert.match(fn, /todayMarkerMarkup\(/);
  assert.match(stats, /class="chart__axis budget-stats__today-label"[^>]*>\$\{t\('common\.today'\)\}/, 'die Marke nennt den Tag');
  // Schritt 2 hat das Einzeichnen eingebaut: die Zukunft steht IN der Gruppe, die sich einzeichnet.
  const group = fn.slice(fn.indexOf('<g class="budget-stats__lines">'), fn.indexOf('</g>'));
  assert.match(group, /budget-stats__future/);
  assert.match(fn, /drawChartOnce\('budget-stats-trend', \{ lines: host\.querySelector\('\.budget-stats__lines'\) \}\)/);
  const rules = [...eachRule(budgetCss)];
  const future = rules.find(({ selector }) => selector.trim() === '.budget-stats__future');
  assert.match(future?.body ?? '', /stroke-dasharray:/, 'die Zukunft ist gestrichelt');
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
  const fn = stats.slice(stats.indexOf('function renderTrendChart()'), stats.indexOf('/** Die Flaeche des Verlaufs'));
  assert.match(fn, /trendLegendFigures\(incomes, rawIncomes, markIndex, todayIndex >= 0\)/);
  assert.match(fn, /trendLegendFigures\(expenses, rawExpenses, markIndex, todayIndex >= 0\)/);
  assert.match(fn, /markMarkup\(\{ x: chartX\(markIndex, s\.length, geo\), income: incomes\[markIndex\], expenses: expenses\[markIndex\]/,
    'Punkt und Legende lesen dieselbe Reihe am selben Index');
  assert.match(fn, /wireTrendPoints\(host, shown, pointKey, s, todayIndex >= 0 \? markIndex : null\)/,
    'auch die Ableselinie startet am beschrifteten Punkt');
});

test('Statistik: alle Bahnen eines Blocks sind gleich lang - eine Skala je Block (Re-Critique 2026-10-17)', () => {
  // Jede Zeile war ihr eigenes Raster mit `auto` als Betragsspalte; die Bahnen
  // liefen 171 bis 191px. Die Zeilen teilen sich jetzt per subgrid die Spalten
  // ihres Blocks.
  const rules = [...eachRule(budgetCss)];
  const sel = '.budget-chart-block__rows:not(.budget-overview__aside .budget-chart-block__rows)';
  const host = rules.find((r) => r.selector.trim() === sel);
  const row = rules.find((r) => r.selector.trim() === `${sel} > .budget-bar-row`);
  assert.ok(host && row, 'die Blockzeilen teilen sich ein Raster');
  assert.match(host.body, /display:\s*grid/);
  assert.match(host.body, /grid-template-columns:\s*168px minmax\(0, 1fr\) auto/, 'dieselben Spalten wie die Einzelzeile');
  assert.match(row.body, /grid-template-columns:\s*subgrid/);
  assert.match(row.body, /grid-column:\s*1 \/ -1/);
  for (const r of [host, row]) {
    assert.match(r.at.join(' '), /@container budget-page \(min-width: 480px\)/, 'erst ab der Dreispalten-Stufe');
    assert.match(r.at.join(' '), /@supports \(grid-template-columns: subgrid\)/, 'ohne subgrid bleibt das Zeilenraster');
  }
});

test('R17: mobil rechnet der Verlauf auf einer hoeheren Flaeche (mindestens 160px bei 390px Fenster)', async () => {
  const { __test: st } = await import('../public/pages/budget/stats.ts');
  // 390px Fenster: 358px Karte, davon 34px Achsenpolster - das SVG ist 324px breit.
  const height = 324 * st.TREND_CHART_NARROW.H / st.TREND_CHART_NARROW.W;
  assert.ok(height >= 160, `das Diagramm stuende bei ${Math.round(height)}px (vorher 108)`);
  assert.match(stats, /matchMedia\?\.\('\(max-width: 639px\)'\)\?\.matches === true \? TREND_CHART_NARROW : CHART/);
  const fn = stats.slice(stats.indexOf('function renderTrendChart()'), stats.indexOf('/** Die Flaeche des Verlaufs'));
  assert.match(fn, /const ratio = H === CHART\.H \? '' : `aspect-ratio: \$\{W\} \/ \$\{H\}`;/,
    '`.chart` traegt 600/200 als Seitenverhaeltnis - die hoehere Flaeche sagt ihres selbst an');
  assert.match(fn, /viewBox="0 0 \$\{W\} \$\{H\}" \$\{optionalAttr\('style', ratio\)\}/);
  assert.doesNotMatch(fn.replace(/H === CHART\.H/g, ''), /CHART\.(W|H)|chartX\(i, s\.length\)|chartXLabelsMarkup\([^;]*\)\)\)\}/,
    'Kurve, Raster, Achse und Punkte rechnen mit derselben Geometrie');
  // Seit R18 kurze Achsenlabels (`axisLabels`) - weiter in der Geometrie der Flaeche.
  assert.match(fn, /chartXLabelsMarkup\(axisLabels\(s\.map\(\(p\) => p\.period\)\), geo\)/);
  assert.match(fn, /chartX\(i, s\.length, geo\) \/ geo\.W/, 'auch die Ablesepunkte');
});

test('R17: der Leerzustand der Statistik traegt eine Handlung - nur fuer den, der schreiben darf', () => {
  assert.match(stats, /action: typeof view\.ctx\.onAddEntry === 'function'\s*\? \{ label: t\('budget\.emptyAction'\), icon: 'plus', attrs: \{ id: 'budget-stats-empty-add' \} \}\s*: undefined/);
  assert.match(stats, /querySelector\('#budget-stats-empty-add'\)\?\.addEventListener\('click', \(\) => view\.ctx\.onAddEntry\?\.\(/);
  assert.match(budget, /onAddEntry: readOnly\(\) \? null : \(period\) => openBudgetModal\(\{ mode: 'create', period \}\)/,
    'bei `read` reicht das Budget keine Handlung herein');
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
  // Verdrahtung: das Panel reicht den Zeitraum der GELADENEN Daten herein, und
  // der Dialog rechnet sein Datum ueber genau diese Funktion.
  assert.match(stats, /onAddEntry\?\.\(\s*(?:\/\/[^\n]*\n\s*)*view\.data \? \{ from: view\.data\.from, to: view\.data\.to \} : null,/);
  const dialog = budget.slice(budget.indexOf('function openBudgetModal('), budget.indexOf('function openBudgetModal(') + 1600);
  assert.match(dialog, /function openBudgetModal\(\{ mode, entry = null, initialType = '', period = null \}\)/);
  assert.match(dialog, /const defaultDate = newEntryDefaultDate\(period, state\.month, today\);/);
});

test('R17: in der Statistik stehen Ausgaben und Einnahmen nebeneinander, der Name in der Zeilentypo', () => {
  const rules = [...eachRule(budgetCss)];
  const at = (re) => (r) => r.at.some((a) => re.test(a));
  const wide = rules.find((r) => r.selector.trim() === '.budget-stats__main--wide .budget-chart' && at(/budget-page\s*\(\s*min-width:\s*960px\s*\)/)(r));
  assert.match(wide?.body ?? '', /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/,
    'zwei Bloecke je ~480-550px statt einer 830px langen Balkenbahn zwischen Name und Betrag');
  const label = rules.find((r) => r.selector.trim() === '.budget-stats__main--wide .budget-bar-row__label' && at(/budget-page\s*\(\s*min-width:\s*480px\s*\)/)(r));
  // R21 (D4): Lesetext ist Subheadline 15 - 14 ist die Stufe der Bedienelemente.
  assert.match(label?.body ?? '', /font-size:\s*var\(--type-secondary\)/, '15px statt der 12px-Caption');
  assert.match(label?.body ?? '', /color:\s*var\(--color-text-primary\)/);
  // Die Seitenleiste der Uebersicht behaelt die kompakte Form - seit R21 (D4)
  // in der Metazeile (Footnote 13) statt in der 12px-Caption der Badges.
  const base = rules.find((r) => r.selector.trim() === '.budget-bar-row__label' && r.at.length === 0 && /font-size/.test(r.body));
  assert.match(base?.body ?? '', /font-size:\s*var\(--type-caption\)/);
  const amount = rules.find((r) => r.selector.trim() === '.budget-bar-row__amount' && r.at.length === 0 && /font-size/.test(r.body));
  assert.match(amount?.body ?? '', /font-size:\s*var\(--type-caption\)/, 'der Betrag steht neben dem Namen in derselben Stufe');
});

// Review an #1767: zwei Stellen, die an der Fensterbreite haengen.
test('R17: der Verlauf zeichnet neu, wenn das Fenster die Schwelle kreuzt; ein Menue setzt ALLE Ausloeser zurueck', () => {
  const watch = stats.slice(stats.indexOf('function watchTrendBreakpoint(panel)'), stats.indexOf('function trendGeometry()'));
  assert.ok(watch.length > 0, 'watchTrendBreakpoint fehlt');
  assert.match(watch, /matchMedia\?\.\('\(max-width: 639px\)'\)/, 'dieselbe Schwelle wie trendGeometry()');
  assert.match(stats, /trendGeometry\(\) \{\s*return globalThis\.window\?\.matchMedia\?\.\('\(max-width: 639px\)'\)/);
  assert.match(watch, /addEventListener\('change', onChange\)/);
  assert.match(watch, /if \(!panel\.isConnected\) \{\s*mql\.removeEventListener\('change', onChange\)/, 'meldet sich ab, wenn das Panel weg ist');
  assert.match(watch, /trendWatch\?\.mql\.removeEventListener/, 'ein Lauscher, nicht einer je Aufbau');
  assert.match(stats, /renderTrendChart\(\);\s*watchTrendBreakpoint\(view\.root\);/);
  // Der Aufruf steht in renderBodyContent(body): dort gibt es KEIN `panel`.
  // Die erste Fassung uebergab es trotzdem - ein ReferenceError bei jedem
  // Aufbau mit Daten, nach dem Balken, Donut und Export nicht mehr liefen
  // (Review an #1767; der Textvergleich des Aufrufs allein sah das nicht).
  const bodyStart = stats.indexOf('function renderBodyContent(body)');
  const bodyFn = stats.slice(bodyStart, stats.indexOf('\nfunction ', bodyStart + 10));
  assert.ok(bodyStart !== -1 && bodyFn.length > 0, 'renderBodyContent nicht gefunden');
  assert.doesNotMatch(bodyFn.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, ''), /\bpanel\b/, 'kein `panel` im Rumpf von renderBodyContent');

  const menu = read('../public/utils/popover-menu.js');
  const toggle = menu.slice(menu.indexOf('function onToggle(event)'));
  assert.match(toggle, /querySelectorAll\(`\[popovertarget="\$\{panel\.id\}"\]`\)\) el\.setAttribute\('aria-expanded', 'false'\);[\s\S]*?trigger\?\.setAttribute\('aria-expanded', String\(event\.newState === 'open'\)\)/,
    'erst alle auf false, dann der sichtbare auf den Zustand');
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
  const { leadStep, leadCardClass } = await import('../public/utils/metric-card.js');
  const { glanceLeadClass, metricGlanceHtml } = await import('../public/utils/metric-glance.js');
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

  // CSS (R23, D12): EINE feste Stufe je Ort aus Tokens - Kurzzeile Title 1,
  // Seitenspalte Large Title, beides semibold; kleiner nur ueber `data-fit`,
  // das fitMetricLeads() nach einer Messung setzt. Keine Laengenstufen mehr.
  const rules = [...eachRule(read('../public/styles/panel.css'))];
  const rule = (sel) => rules.find((r) => r.at.length === 0 && r.selector.trim() === sel);
  const size = (sel) => /font-size:\s*([^;]+);?\s*(?:[a-z-]+:|$)/.exec(rule(sel)?.body.replace(/\/\*[\s\S]*?\*\//g, '') ?? '')?.[1].trim();
  assert.equal(size('.budget-glance--lead .budget-glance__value'), 'var(--text-3xl)', 'mobil 28px, fest');
  assert.match(rule('.budget-glance--lead .budget-glance__value').body, /font-weight:\s*var\(--font-weight-semibold\)/);
  assert.equal(size('.budget-glance .budget-glance__row .budget-glance__value[data-fit="1"]'), 'var(--text-2xl)');
  assert.equal(size('.budget-glance .budget-glance__row .budget-glance__value[data-fit="2"]'), 'var(--text-xl)');
  const panelText = read('../public/styles/panel.css');
  assert.doesNotMatch(panelText, /lead-(?:long|xlong|xxlong)\b/, 'keine Laengenstufen-Klassen mehr');
  assert.doesNotMatch(panelText, /\d+(?:\.\d+)?(?:vw|cqi)\s*,\s*var\(--text-[345]xl\)/, 'keine Viewport-/Container-Leiter fuer die Leitzahl');
  assert.match(rule('.budget-glance__value').body, /white-space:\s*nowrap/, 'ein Betrag ueber zwei Zeilen ist keine Kennzahl');
  assert.match(rule('.budget-glance--lead .budget-glance__flows').body, /flex:\s*1 0 100%/, 'die Nebenwerte bekommen ihre eigene Zeile');
  // In der Reihe treten die anderen zurueck: R24 (G4-Budget-P2-2) als EINE
  // feste Nebenzahl in Headline 17 - vorher 22/20/18 je nach Ort.
  const quiet = rules.filter((r) => r.selector.trim() === '.metric-grid--led > .metric-card:not(.metric-card--lead) > .metric-card__value');
  assert.equal(quiet.length, 1, 'EINE Regel, keine Container-Stufen fuer die Nebenzahl');
  assert.equal(quiet[0].at.length, 0);
  assert.equal(size('.metric-grid--led > .metric-card:not(.metric-card--lead) > .metric-card__value'), 'var(--type-card-title)', 'Nebenzahl = Headline 17');
  assert.match(quiet[0].body, /font-weight:\s*var\(--font-weight-semibold\)/);
  assert.equal(size('.budget-glance__value'), 'var(--type-card-title)', 'der Wert der Kurzzeile ohne Leitzahl ist dieselbe Nebenzahl');
  // In der Seitenspalte steigt die Leitzahl auf Large Title: die Spalte sagt es
  // mit dem leeren `--metric-rail`, EINE Regel in panel.css setzt ihn vor die
  // Stufe. Ohne ihn ist `--_metric-lead` ungueltig und Title 1 greift.
  const panelCss = panelText;
  const lead = rules.filter((r) => r.selector.trim() === '.metric-card--lead > .metric-card__value');
  assert.equal(lead.length, 1, 'EINE Regel, keine Container-Stufen mehr');
  assert.match(lead[0].body, /--_metric-lead:\s*var\(--metric-rail\) var\(--metric-lead-size\)/);
  assert.match(lead[0].body, /font-size:\s*var\(--_metric-lead, var\(--text-3xl\)\)/);
  assert.match(lead[0].body, /font-weight:\s*var\(--font-weight-semibold\)/);
  assert.match(rule('.metric-card--lead').body, /--metric-lead-size:\s*var\(--text-4xl\)/, 'Seitenspalte 34px');
  assert.equal(size('.metric-card .metric-card__value[data-fit="1"]'), 'var(--text-2xl)');
  assert.equal(size('.metric-card .metric-card__value[data-fit="2"]'), 'var(--text-xl)');
  const railOn = /--metric-rail:\s*;/;
  assert.match(rule('.metric-grid--rail').body + panelCss.match(/\.metric-grid--rail \{[^}]*--metric-rail[^}]*\}/)?.[0], railOn);
  const subsCss = read('../public/styles/subscriptions.css');
  // Seit R24 (E2) traegt nur noch die Uebersicht eine Kennzahl-Spalte;
  // Darlehen und Abos fuehren die Kurzzeile oben in der Bahn.
  for (const sel of ['.budget-overview__aside .metric-grid--led']) {
    const r = [...eachRule(budgetCss + subsCss)].find((x) => x.selector.trim() === sel);
    assert(r && railOn.test(r.body), `${sel}: die Spalte meldet sich als Spalte`);
    assert.doesNotMatch(r.body, /--metric-quiet-size/, `${sel}: kein eigener Grad fuer die Nebenzahl (R24)`);
  }
  assert.doesNotMatch(withoutComments(panelText + budgetCss + subsCss), /--metric-quiet-size/, 'die Stellschraube fuer einen zweiten Nebenzahl-Grad ist entfallen');
});

test('R23 D12: die Leitzahl wird nur kleiner, wenn sie nicht passt (fitMetricLeads)', async () => {
  const { fitMetricLeads } = await import('../public/utils/metric-card.js');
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
  // Die echten Aufrufer: jedes Zeichnen im Budget und in den Abos misst.
  for (const [file, src] of [['budget/index.ts', budget], ['subscriptions/common.ts', read('../public/pages/subscriptions/common.ts')]]) {
    // Die Abos zeichnen seit PR 2 Vorlagen (`markup`, typisiert), das Budget noch Strings (`html`).
    assert.match(src, /function setHtml\(element(?:: \w+)?, (?:html|markup)(?:: \w+)?\) \{[\s\S]*?fitMetricLeads\(element\);\s*\}/, `${file}: setHtml misst die Leitzahl`);
  }
});

/* EINE DIAGRAMMSPRACHE (Critique R18, 2026-10-07). Gesehen: der Budget-Verlauf
 * ohne Flaeche, mit drei Strichmustern (durchgezogen, gestrichelt, punktiert),
 * "Heute" bei 390px durchgestrichen, dreimal das volle Datum unter einem Kopf,
 * der den Monat nennt, bis zu sieben Gitterlinien, der Ring mit leerer Mitte
 * neben einem Satz. */
test('R18 Verlauf: drei Gitterlinien, kurze Zeitachse, EIN Strichmuster, Punkt mit Wert, "Heute" ueber der Flaeche', async () => {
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
  const marker = stats.slice(stats.indexOf('function todayMarkerMarkup('), stats.indexOf('/** An den Raendern steht das Wort'));
  assert.match(marker, /class="chart__axis budget-stats__today-label" x="\$\{x\.toFixed\(1\)\}" y="\$\{top\}" dy="-0\.5em"/,
    'das Wort steht eine halbe Schrifthoehe UEBER der obersten Linie');
  assert.doesNotMatch(marker, /dominant-baseline="hanging"/, 'haengend an der Oberkante lag es auf der obersten Gitterlinie');

  // Die Werte der beiden Punkte stossen nie aneinander und nie in die Achsenzeile.
  assert.deepEqual(st.markLabelPlan(5550, 2234, 7000), { income: 'above', expenses: 'below' });
  assert.deepEqual(st.markLabelPlan(1500, 4000, 7000), { income: 'below', expenses: 'above' }, 'die hoehere Serie steht oben, welche es auch ist');
  assert.deepEqual(st.markLabelPlan(5050, 100, 7000), { income: 'above', expenses: 'above' }, 'nah an der Grundlinie: der Wert weicht nach oben aus');
  assert.deepEqual(st.markLabelPlan(300, 100, 7000), { income: 'above', expenses: null }, 'kein Platz: ein Wert genuegt, Legende und Ableselinie nennen den anderen');

  // Markup: Flaeche unter den Einnahmen, Farbe ueber die Klasse, keine Strichelung im Markup.
  const fn = stats.slice(stats.indexOf('function renderTrendChart()'), stats.indexOf('/** Die Flaeche des Verlaufs'));
  assert.match(fn, /<polygon class="budget-stats__area" fill="url\(#budget-stats-area\)" points="\$\{areaPoints\}" \/>/);
  assert.match(fn, /<linearGradient id="budget-stats-area" x1="0" y1="0" x2="0" y2="1">/);
  assert.doesNotMatch(fn, /stroke-dasharray=|stroke="var\(/, 'Strichmuster und Farbe stehen im Stylesheet, nicht im Markup');
  assert.match(fn, /\$\{markMarkup\(\{ x: chartX\(markIndex, s\.length, geo\)/, 'der Punkt mit Wert steht in der Gruppe, die sich einzeichnet');
  assert.ok(fn.indexOf('markMarkup(') < fn.indexOf('</g>'), 'IN der Gruppe');
  assert.match(fn, /<p class="sr-only">\$\{summary\}<\/p>/, 'die Zusammenfassung fuer Screenreader bleibt');
  assert.match(fn, /<div class="budget-stats__card">\s*<div class="budget-stats__trend-wrap">/, 'das Diagramm steht auf einem Traeger');

  const rules = [...eachRule(budgetCss)];
  const body = (sel) => rules.filter((r) => r.selector.trim() === sel).map((r) => r.body).join(';');
  // EIN Strichmuster: nur die Zukunft traegt eines.
  const dashed = rules.filter((r) => /budget-stats__/.test(r.selector) && /stroke-dasharray:/.test(r.body)).map((r) => r.selector.trim());
  assert.deepEqual(dashed, ['.budget-stats__future'], 'gestrichelt heisst im Diagramm nur: kommt noch');
  assert.doesNotMatch(body('.budget-stats__swatch--expense'), /dashed/, 'auch die Legende strichelt die Ausgaben nicht mehr');
  assert.match(body('.budget-stats__line'), /stroke-linejoin:\s*round/);
  assert.match(body('.budget-stats__line'), /stroke-linecap:\s*round/);
  assert.match(body('.budget-stats__line--income'), /stroke:\s*var\(--color-success\)/);
  assert.match(body('.budget-stats__line--expense'), /stroke:\s*var\(--color-text-secondary\)/);
  assert.match(body('.budget-stats__area-to'), /stop-opacity:\s*0\b/, 'die Flaeche laeuft auf 0 aus');
  assert.match(body('.budget-stats__mark-value'), /fill:\s*var\(--color-text-primary\)/, 'der Wert traegt Textfarbe, nicht die der Serie');
  assert.match(body('.budget-stats__mark-value'), /paint-order:\s*stroke/, 'ein Hof haelt Gitter und Kurve aus den Ziffern');
  assert.match(body('.budget-stats__card'), /background:\s*var\(--color-surface\)/);
  assert.match(body('.budget-stats__card'), /border-radius:\s*var\(--radius-lg\)/);
  // Grafikkontrast 3:1 gegen den Traeger, in beiden Themes gerechnet.
  const { contrastRatio } = await import('../public/utils/contrast.js');
  for (const [name, ink, surface] of [
    ['Einnahmen hell', '#1E7B35', '#FFFFFF'], ['Einnahmen dunkel', '#30D158', '#2B2825'],
    ['Ausgaben hell', '#63615B', '#FFFFFF'], ['Ausgaben dunkel', '#B4AEA5', '#2B2825'],
  ]) {
    assert.ok(contrastRatio(ink, surface) >= 3, `${name}: ${contrastRatio(ink, surface)}`);
  }
  const tokens = read('../public/styles/tokens.css');
  for (const hex of ['--_color-success:       #1E7B35', '--_color-success:       #30D158', '--_neutral-600: #63615B', '--_neutral-600: #B4AEA5', '--_color-surface:          #2B2825']) {
    assert.ok(tokens.includes(hex), `die gerechneten Werte sind die der Tokens: ${hex}`);
  }
});

test('R18: der Ring traegt seine Summe in der Mitte, der Satz bleibt zugaenglich', () => {
  const fn = stats.slice(stats.indexOf('function renderDonut()'), stats.indexOf('function renderExport()'));
  assert.match(fn, /<svg viewBox="0 0 160 160" class="budget-stats__donut" aria-hidden="true">/, 'das Bild bleibt stumm - der Satz spricht');
  assert.match(fn, /<text class="budget-stats__donut-total"[^>]*text-anchor="middle">\$\{formatMoneyAxis\(total, view\.ctx\.currency\)\}<\/text>/);
  assert.match(fn, /<text class="budget-stats__donut-label"[^>]*>\$\{t\('budget\.statsExpenses'\)\}<\/text>/, 'zweite Zeile: was der Ring teilt');
  assert.match(fn, /<p class="sr-only">\$\{summary\}<\/p>/, 'Segmente, groesstes und die genaue Summe stehen weiter im Baum');
  assert.doesNotMatch(stats, /budget-stats__donut-note/, 'kein sichtbarer Fliesstext mehr neben dem Ring');
  assert.match(fn, /drawChartOnce\('budget-stats-donut', \{ arcs: host\.querySelectorAll\('\.budget-stats__donut circle'\) \}\)/);
  const rules = [...eachRule(budgetCss)];
  const body = (sel) => rules.filter((r) => r.selector.trim() === sel).map((r) => r.body).join(';');
  assert.match(body('.budget-stats__donut-total'), /font-variant-numeric:\s*tabular-nums/);
  assert.match(body('.budget-stats__donut-total'), /fill:\s*var\(--color-text-primary\)/);
  assert.match(body('.budget-stats__donut-wrap'), /justify-content:\s*center/, 'der Ring sitzt mittig auf seinem Traeger, nicht neben Leere');
  assert.doesNotMatch(budgetCss, /budget-stats__donut-note/);
});

/* EIN STAND IST KEINE NACHRICHT (Critique R18, 2026-10-07): "Gruen an fast
 * jedem Kontostand". Gruen bleibt Veraenderungen und Einnahmen vorbehalten. */
test('R18 Konten: Staende in Textfarbe, nur das Minus ist rot - auch das Nettovermoegen', () => {
  const rules = [...eachRule(budgetCss)];
  const colored = rules.filter((r) => /\.budget-account__balance/.test(r.selector) && /(^|[;\s])color:/.test(r.body))
    .map((r) => `${r.selector.trim()} -> ${/(?:^|[;\s])color:\s*([^;]+)/.exec(r.body)[1].trim()}`);
  assert.deepEqual(colored, ['.budget-account__balance--negative -> var(--color-danger)'],
    'ein Kontostand ueber null traegt keine eigene Farbe');
  const zuvor = { accounts: budgetUi.state.accounts, netWorth: budgetUi.state.netWorth };
  try {
    budgetUi.state.accounts = [{ id: 1, name: 'Giro', type: 'checking', current_balance: 10, starting_balance: 0, archived: 0 }];
    budgetUi.state.netWorth = 25064.21;
    const plus = budgetUi.renderAccountsPage();
    assert.match(plus, /budget-glance__value budget-glance__value--neutral">/, 'Kurzzeile: Textfarbe');
    assert.doesNotMatch(plus, /class="metric-card/, 'seit R24 (E2) keine Karte daneben');
    assert.doesNotMatch(plus, /metric-card--positive|budget-glance__value--positive/);
    budgetUi.state.netWorth = -12;
    const minus = budgetUi.renderAccountsPage();
    assert.match(minus, /budget-glance__value budget-glance__value--negative">/);
  } finally {
    Object.assign(budgetUi.state, zuvor);
  }
});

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

/* Der Wisch (utils/period-swipe.js) blendet nach onStep das erste Kind des
 * Traegers ein. Hat der Schritt nicht gezeichnet, ist das noch das ALTE Panel.
 * Gemessen an der echten Geste: Finger auf, Finger weiter, Finger ab. */
const periodSwipe = await import('../public/utils/period-swipe.js');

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

/* EINE SCHREIBWEISE IST VERBOTEN, deshalb hier ein Textguard: `loadMonth(
 * state.month)` laedt den GEZEIGTEN Monat und nimmt damit einen Schritt
 * zurueck, der noch laedt. Achtzehn Stellen laden nach einem Schreiben neu;
 * getrieben ist oben eine. Erlaubt bleibt der Erstaufruf in render() - dort ist
 * `state.month` eben gesetzt und nichts unterwegs. Kommentare zaehlen nicht. */
test('#1781: neu geladen wird ueber reloadMonth() - loadMonth(state.month) steht nur im Erstaufruf', () => {
  const code = withoutCommentsKeepingLines(budget);
  const stellen = code.split('\n')
    .map((line, i) => [i + 1, line.trim()])
    .filter(([, line]) => /loadMonth\(\s*state\.month\s*\)/.test(line));
  assert.deepEqual(stellen.map(([, line]) => line), ['await Promise.all([loadMonth(state.month), loadAccounts()]);'],
    `loadMonth(state.month) ausserhalb des Erstaufrufs - reloadMonth() nehmen (Zeilen ${stellen.map(([n]) => n).join(', ')})`);
  const renderStart = code.indexOf('export async function render(container, { user }) {');
  const renderEnde = code.indexOf('\n}\n', renderStart);
  const erstaufruf = code.indexOf('loadMonth(state.month)');
  assert.ok(renderStart > -1 && erstaufruf > renderStart && erstaufruf < renderEnde, 'und der steht in render()');
  // Gegenprobe des Lesers: die Neulade-Stellen sind da und werden gesehen.
  assert.ok((code.match(/\breloadMonth\(\)/g) ?? []).length >= 18, 'Vorbedingung: der Guard liest die Neulade-Stellen');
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

test('#1844: der Tipp auf die erwartete Abo-Zeile wechselt in den Abo-Reiter - auch bei Nur-lesen', () => {
  const handler = budget.slice(budget.indexOf("_container.querySelector('#budget-list')?.addEventListener('click'"));
  const riegel = handler.indexOf('if (action && readOnly() && !READ_SAFE_ACTIONS.has(action.dataset.action)) return;');
  const sprung = handler.indexOf("e.target.closest('[data-open-subscription]')");
  const zeile_ = handler.indexOf("e.target.closest('.budget-entry[data-id]')");
  assert.ok(riegel > -1 && sprung > riegel && sprung < zeile_, 'nach dem Riegel, vor dem Zeilen-Klick');
  // Kein `data-action`: der Wechsel liest nur, wie der Zustaendigen-Filter -
  // die Positivliste der Aktionen bleibt, wie sie ist.
  assert.doesNotMatch(budget, /data-action="open-subscription"/);
});

test('#1844: der Sprung zum Abo nimmt die Filter der Abo-Liste weg - das Abo, zu dem die Zeile fuehrt, steht da', async () => {
  const abosModul = /** @type {any} */ (await import('../public/pages/subscriptions/index.ts'));
  const { state } = abosModul.__test;
  const vorher = { query: state.query, categoryId: state.categoryId, paymentMethodId: state.paymentMethodId, status: state.status, sort: state.sort };
  try {
    // Ein Filter aus einem frueheren Besuch: die Liste zeigte damit nur
    // pausierte Abos, und ein laufendes - das einzige, das projiziert wird -
    // fehlte genau dort, wohin die Zeile fuehrt.
    Object.assign(state, { query: 'gym', categoryId: '4', paymentMethodId: '6', status: 'paused' });
    assert.equal(typeof abosModul.clearSubscriptionFilters, 'function');
    abosModul.clearSubscriptionFilters();
    assert.deepEqual(
      { query: state.query, categoryId: state.categoryId, paymentMethodId: state.paymentMethodId, status: state.status },
      { query: '', categoryId: '', paymentMethodId: '', status: 'all' },
    );
    assert.equal(abosModul.__test.activeFilters().length, 0);
    assert.equal(state.sort, vorher.sort, 'die Sortierung nimmt nichts weg und bleibt');
  } finally { Object.assign(state, vorher); }
  // Und der Aufrufer ruft sie, bevor er den Reiter wechselt.
  const handler = budget.slice(budget.indexOf("e.target.closest('[data-open-subscription]')"));
  const clear = handler.indexOf('clearSubscriptionFilters()');
  const wechsel = handler.indexOf("_tablist?.setActive('subscriptions'");
  assert.ok(clear > -1 && clear < wechsel, 'erst die Filter, dann der Wechsel');
});

/* Critique 2026-10-16 (Block G6): die Kurzzeile der Uebersicht ist mobil EINE
 * Zeile, bis man sie aufklappt (erste Buchung y=384 -> 285 bei 390x844); der
 * Startsaldo eines Kontos bricht nicht mehr von seinem Betrag; eine Kategorie
 * traegt in Uebersicht, Plan und Statistik DIESELBE Farbe (D9), der Zustand
 * des Plans spricht ueber Text und Icon. */
test('Critique 2026-10-16: Kurzzeile einzeilig bis aufgeklappt, Startsaldo beim Betrag, eine Farbe je Kategorie (D9)', () => {
  const summe = { income: 3000, expenses: -950, balance: 2050, byCategory: [
    { category: 'housing', income: 0, expenses: -700, total: -700 },
    { category: 'food', income: 0, expenses: -250, total: -250 },
  ], pending: { count: 0 } };
  const html = uebersicht({ month: monthKey(0), entries: [zeile()], summary: summe });
  assert.match(html, /<div class="row-carrier budget-glance budget-glance--fold budget-glance--lead/, 'die Uebersicht faltet ihre Kurzzeile');

  const panel = [...eachRule(read('../public/styles/panel.css'))];
  const hides = panel.find((r) => /display:\s*none/.test(r.body)
    && r.selector.includes('.budget-glance--fold .budget-glance__balance[aria-expanded="false"] .budget-glance__flows'));
  assert.ok(hides, 'eingeklappt keine Ein/Aus-Zeile');
  // Eigene Regel (F4.2): in der Liste mit der Ein/Aus-Zeile verwarf ein
  // Browser ohne :has() beide.
  const hidesCats = panel.find((r) => /display:\s*none/.test(r.body)
    && /\.budget-glance--fold:has\(\.budget-glance__balance\[aria-expanded="false"\]\) \.budget-glance__categories/.test(r.selector));
  assert.ok(hidesCats, 'eingeklappt keine Kategorien-Zeile');
  const lead = panel.find((r) => r.selector.trim() === '.budget-glance--fold.budget-glance--lead .budget-glance__lead');
  assert.match(lead?.body ?? '', /flex-direction:\s*row/, 'Etikett und Saldo in EINER Zeile');

  // Konten: seit R24 (G4-Budget-P3-1) kein Startsaldo mehr in der Zeile - er
  // steht im Kopf des Kontoauszugs. Mobil loest sich die Saldo-Spalte auf.
  const budgetJs = pageSource('budget');
  assert.doesNotMatch(budgetJs, /budget-account__starting|budget-account__type-start/, 'kein Startsaldo in der Kontozeile');
  const css = [...eachRule(budgetCss)];
  assert.ok(!css.some((r) => /budget-account__starting|budget-account__type-start/.test(r.selector)), 'und keine Regel mehr dafuer');
  const phone = (r) => r.at.some((a) => /max-width:\s*639px/.test(a));
  assert.ok(css.some((r) => phone(r) && r.selector.split(',').map((x) => x.trim()).includes('.budget-account__figures') && /display:\s*contents/.test(r.body)),
    'mobil loest sich die Saldo-Spalte auf');
  assert.match(budgetJs, /<span class="budget-account__type">\$\{accountTypeLabel\(a\.type\)\}<\/span>/, 'die Art-Zeile nennt nur die Art');
  assert.ok(css.some((r) => phone(r) && /\.budget-account__type\b/.test(r.selector) && /grid-column:\s*2 \/ 4/.test(r.body)),
    'die Art-Zeile laeuft bis unter den Saldo');
  assert.ok(css.some((r) => phone(r) && r.selector.trim() === '.budget-account__balance' && /grid-row:\s*1;/.test(r.body)),
    'der Saldo steht in der ersten Zeile neben dem Namen');

  // D9: die Uebersicht faerbt mit der geteilten Zuordnung - seit R19 nach der
  // Stelle im Katalog (state.meta), nicht nach der groessten Ausgabe.
  const vorherMeta = budgetUi.state.meta;
  budgetUi.state.meta = { ...vorherMeta, expenseCategories: [{ key: 'housing', name: 'Housing' }, { key: 'food', name: 'Food' }] };
  let bars;
  try { bars = budgetUi.renderCategoryBars(summe.byCategory); } finally { budgetUi.state.meta = vorherMeta; }
  // Die Farbe steht am Track (#2084), das Fuell-Element erbt sie.
  assert.match(bars, /;--bar-fill:var\(--chart-series-1\)">\s*<span class="budget-bar-row__fill[^>]*data-bar-key="expenses:housing"/, 'Wohnen: Serie 1');
  assert.match(bars, /;--bar-fill:var\(--chart-series-2\)">\s*<span class="budget-bar-row__fill[^>]*data-bar-key="expenses:food"/, 'Ernaehrung: Serie 2');
  // Plan: der Balken traegt die Kategoriefarbe, nicht den Zustand.
  const plans = budgetPartSource('plans.ts');
  assert.match(plans, /const fill = view\.ctx\.categoryColor\?\.\(p\.category\);/);
  assert.match(plans, /optionalAttr\('style', fill \? `--plan-fill:\$\{fill\}` : ''\)/);
  assert.match(budgetJs, /categoryColor: \(category\) => categoryColor\(categoryColors\(state\.summary\?\.byCategory\), category\)/,
    'der Plan bekommt dieselbe Zuordnung wie die Uebersicht');
  const fillRule = css.find((r) => r.selector.trim() === '.budget-plan-row__fill');
  assert.match(fillRule?.body ?? '', /background-color:\s*var\(--plan-fill/, 'Planbalken: Kategoriefarbe');
  assert.doesNotMatch(fillRule?.body ?? '', /--plan-tone-color/, 'der Zustand faerbt den Balken nicht mehr um');
  assert.match(plans, /data-lucide="\$\{stateIcon\}"/, 'der Zustand spricht mit Icon und Text');
  // R20: dazu categoryTexture (Schraffur bei Tritanopie) aus derselben Datei.
  assert.match(stats, /import \{ CATEGORY_SERIES_COLORS, CATEGORY_OTHER_COLOR, categoryColorIndex, categoryColor(?:, categoryTexture)? \} from '\/utils\/budget-category-colors\.js';/,
    'die Statistik nimmt dieselbe Zuordnung');
});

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

test('der Buchungsdialog meldet ueber reportFieldErrors(entryFormErrors(...)) und bricht nicht mehr einzeln ab', () => {
  const src = pageSource('budget');
  assert.match(src, /if \(reportFieldErrors\(entryFormErrors\(panel, \{/);
  const save = src.slice(src.indexOf("const title      = panel.querySelector('#bm-title')"), src.indexOf('const amount = currentType === '));
  assert.doesNotMatch(save, /reportFieldError\(/, 'im Speicherpfad steht wieder ein einzelner Abbruch');
  // Dieselbe Regel in den anderen Dialogen mit unabhaengigen Feldern.
  for (const [file, marker] of [
    ['budget/dialogs/account.ts', "const balanceEl = panel.querySelector('#am-balance')"],
    ['calendar/event-save.ts', 'if (reportFieldErrors(fieldErrors)) return;'],
    ['meals/dialogs/meal-save.ts', 'if (reportFieldErrors(['],
    ['subscriptions.js', 'if (reportFieldErrors(fieldErrors)) return;'],
  ]) {
    const src = file === 'subscriptions.js' ? pageSource('subscriptions') : readFileSync(new URL(`../public/pages/${file}`, import.meta.url), 'utf8');
    assert.ok(src.includes(marker), `${file}: ${marker}`);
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

// R19 (Critique 2026-10-16): "Dark-Fortschrittsspur #0F0E0D wirkt wie ein
// Loch". Bahnen und Mulden stehen auf --color-fill-well (dunkel #37332E,
// 1,17:1 ueber der Karte), nicht auf --color-surface-2 (dunkel das Fast-Schwarz
// unter der Buehne).
test('R19: Fortschrittsbahnen sind Mulden, keine Loecher', () => {
  const sheets = { budget: budgetCss, panel: read('../public/styles/panel.css'), dashboard: read('../public/styles/dashboard.css'), rewards: read('../public/styles/rewards.css') };
  const wanted = {
    budget: ['.budget-loan-card__progress', '.budget-plan-row__track'],
    panel: ['.metric-card__progress'],
    dashboard: ['.budget-widget__share'],
    rewards: ['.rw-ledger-row__icon'],
  };
  for (const [sheet, selectors] of Object.entries(wanted)) {
    const rules = [...eachRule(sheets[sheet])].filter((r) => !r.at.length);
    for (const sel of selectors) {
      const body = rules.find((r) => r.selector.trim() === sel)?.body ?? '';
      assert.match(body, /background(-color)?:\s*var\(--color-fill-well\)/, `${sel}: ${body.match(/background[^;]*/)?.[0]}`);
    }
  }
});

// R19: breit stand die Abo-Beschreibung zweimal (hinter dem Namen UND vorn in
// der Meta-Zeile), weil `.subscription-card__meta > span { display:
// inline-flex }` die versteckende Einzelklasse per Spezifitaet schlug. Die
// Regel, die sie breit verbirgt, ist mindestens so spezifisch.
test('R19: die Abo-Beschreibung steht breit nur einmal', () => {
  const css = [...eachRule(read('../public/styles/subscriptions.css'))];
  const hide = css.find((r) => !r.at.length && /display:\s*none/.test(r.body) && /subscription-card__meta-desc/.test(r.selector));
  assert.ok(hide, 'keine Regel verbirgt die Meta-Fassung breit');
  assert.equal(hide.selector.trim(), '.subscription-card__meta > .subscription-card__meta-desc',
    'gleich spezifisch wie .subscription-card__meta > span und spaeter - sonst gewinnt inline-flex');
});


// R20 (Re-Critique 2026-10-17, A4 P3): die Ratenliste war unbegrenzt (16 Raten,
// mobil 1376px), und schmal hing "·" am Ende der ersten Meta-Zeile.
test('R20: die Raten zeigen die letzten sechs, der Trenner faellt beim Umbruch mit der Rate', () => {
  const loan = { id: 1, title: 'Bau', borrower: 'Bank', installment_count: 312, currency: 'EUR', direction: 'borrowed',
    payments: Array.from({ length: 8 }, (_, i) => ({ id: i + 1, installment_number: i + 1, paid_date: `2026-0${i + 1}-01`, amount: 900 })) };
  const vorher = budgetUi.state.loanPaymentsExpanded;
  try {
    budgetUi.state.loanPaymentsExpanded = false;
    const html = budgetUi.renderLoanTransactions([loan]);
    assert.equal((html.match(/budget-entry--loan budget-entry--more/g) ?? []).length, 2, 'zwei von acht hinter dem Knopf');
    assert.match(html, /data-action="toggle-loan-payments"[^>]*aria-expanded="false"/);
    assert.match(html, /budget\.showAllPlanned\{"count":8\}/);
    const wenige = budgetUi.renderLoanTransactions([{ ...loan, payments: loan.payments.slice(0, 6) }]);
    assert.doesNotMatch(wenige, /toggle-loan-payments|budget-entry--more/, 'bis sechs kein Knopf');
  } finally { budgetUi.state.loanPaymentsExpanded = vorher; }
  const rules = [...eachRule(budgetCss)];
  const hidden = rules.find((r) => r.selector.trim() === '.budget-loan-transactions:not(.is-expanded) .budget-entry--more');
  assert.match(hidden?.body ?? '', /display:\s*none/);
  const sep = rules.find((r) => r.selector.trim() === '.budget-entry__sep');
  assert.match(sep?.body ?? '', /position:\s*absolute/);
  assert.match(sep.body, /inset-inline-end:\s*100%/, 'links neben der Rate - beim Umbruch ausserhalb der Zeile');
  const meta = rules.find((r) => r.selector.trim() === '.budget-entry--loan .budget-entry__meta');
  assert.match(meta.body, /flex-wrap:\s*wrap/);
});

// Re-Critique 2026-10-17 (A4): in der Abo-Auswertung teilten sich Name und
// Balken den Rest 1,2 : 1 - "Versorgungsdienste" kuerzte bei 390, 1280 und 1440
// neben einem breiten Balken. Der Name nimmt seine Laenge, der Balken den Rest
// bis hinunter auf 2.5rem.
test('Abo-Auswertung: der Kategoriename steht vor dem Balken ungekuerzt', () => {
  const rule = [...eachRule(read('../public/styles/subscriptions.css'))]
    .find(({ selector, at }) => !at.length && selector.trim() === '.subscriptions-chart-rows');
  assert.match(rule?.body ?? '', /grid-template-columns:\s*minmax\(0, max-content\) minmax\(2\.5rem, 1fr\) auto auto;/);
});

// Re-Critique 2026-10-17 (A4): die einzeilige Metazeile der Buchung kappte bei
// 390 fuenf Kategorien ("Freizeit und Unterhal…"). Sie darf jetzt einmal
// umbrechen und kappt erst nach der zweiten Zeile; die Ratenzeile behaelt ihr
// eigenes Umbruchmuster.
test('Hauptbuch: die Metazeile einer Buchung bricht einmal um, statt die Kategorie zu kappen', () => {
  const rule = [...eachRule(read('../public/styles/budget.css'))]
    .find(({ selector, at }) => selector.trim() === '.budget-entry:not(.budget-entry--loan) .budget-entry__meta'
      && at.some((a) => /@supports \(-webkit-line-clamp: 2\)/.test(a)));
  assert.ok(rule, 'die Zweizeilen-Regel fehlt');
  assert.match(rule.body, /-webkit-line-clamp:\s*2/);
  assert.match(rule.body, /white-space:\s*normal/);
});

// Re-Critique 2026-10-17 (A4): am Tablet (einspaltig, Container unter 960px)
// endeten Uebersicht, Konten, Plan, Darlehen und Statistik auf dem Lesemass
// (834: x 736), Kopf mit Monats-Stepper, Abonnements und Aufteilung bei 818.
// Einspaltig steht jeder Reiter auf der Kante des Kopfs - auch Plan und
// Statistik, die eigene `.app-page`-Wurzeln mit Lesemass sind.
test('Budget einspaltig: jeder Reiter endet an der Kante des Kopfs', () => {
  const rule = [...eachRule(read('../public/styles/budget.css'))]
    .find(({ selector, at }) => at.some((a) => /@container budget-page \(width < 960px\)/.test(a))
      && selector.split(',').map((x) => x.trim()).includes('.budget-tab-panel .app-page'));
  assert.ok(rule, 'die einspaltige Regel fehlt');
  assert.ok(rule.selector.split(',').map((x) => x.trim()).includes('.budget-tab-panel'));
  assert.match(rule.body, /--page-measure:\s*100%/);
});

// #2084: der Mindest-Stummel am Bahnanfang (::after am Track) stand immer im
// Modulton, die Kategoriefarbe sass nur am Fuell-Element - jeder Ausgabenbalken
// begann mit einem andersfarbigen 2px-Strich. Die Farbe gehoert an den TRACK:
// das Fuell-Element erbt sie, und der Stummel liest dieselbe Eigenschaft.
const expenseBarStyles = (html) => [...html.matchAll(
  /class="budget-bar-row__track"(?: style="([^"]*)")?>\s*<(?:span|div) class="budget-bar-row__fill budget-bar-row__fill--expenses"\s+style="([^"]*)"/g,
)].map(([, track = '', fill]) => ({ track, fill }));

test('#2084: der Stummel am Bahnanfang traegt die Farbe der Kategorie', async () => {
  const stub = [...eachRule(budgetCss)].find((r) => r.selector === '.budget-chart-block .budget-bar-row__track::after');
  assert.ok(stub, 'Stummel-Regel fehlt');
  assert.match(stub.body, /background-color:\s*var\(--bar-fill,\s*var\(--bar-stub-color\)\)/,
    'der Stummel liest die Kategoriefarbe, der Blockton ist nur der Rueckfall');

  const state = budgetUi.state;
  const previous = { ...state };
  let subHtml;
  try {
    Object.assign(state, {
      currency: 'EUR', categoryFilter: 'housing', subcategoryFilter: null, responsibleFilterId: null,
      meta: {
        expenseCategories: [{ key: 'housing', name: 'Wohnen' }], incomeCategories: [],
        subcategories: { housing: [{ key: 'rent_mortgage' }, { key: 'utilities' }] },
      },
      entries: [
        { category: 'housing', subcategory: 'utilities', amount: -100 },
        { category: 'housing', subcategory: 'rent_mortgage', amount: -700 },
      ],
      summary: { byCategory: [{ category: 'housing', income: 0, expenses: -800, total: -800 }] },
    });
    subHtml = budgetUi.renderSubcategoryBreakdowns();
  } finally {
    Object.assign(state, previous);
  }
  const statsHtml = await renderCatBarsWith({
    byCategory: [{ category: 'food', expenses: -1200 }, { category: 'rent', expenses: -600 }],
  });

  for (const [where, html] of [
    ['Uebersicht', budgetUi.renderCategoryBars(kategorien())],
    ['Unterkategorien', subHtml],
    ['Statistik', statsHtml],
  ]) {
    const rows = expenseBarStyles(html);
    assert.ok(rows.length >= 2, `${where}: keine Ausgabenbalken gefunden`);
    for (const { track, fill } of rows) {
      assert.match(track, /--bar-fill:/, `${where}: die Kategoriefarbe steht am Track, wo der Stummel sie liest`);
      assert.doesNotMatch(fill, /--bar-fill:/, `${where}: das Fuell-Element erbt sie, statt sie allein zu tragen`);
    }
  }
});

// #2084: die Schraffur der Serien 6/7 stand im Balken fast senkrecht. Ein
// fester Winkel (135deg) bleibt in der um 1/Skala verbreiterten Kachel 45 Grad
// und wird vom scaleX in die Senkrechte gestaucht. Das Eckwort `to bottom right`
// legt die Linien auf die Diagonale der KACHEL - nach dem Stauchen ist die
// Kachel quadratisch und die Diagonale 45 Grad.
test('#2084: die Balkenschraffur folgt der Kacheldiagonale, nicht einem festen Winkel', () => {
  const fill = [...eachRule(budgetCss)].find((r) => r.selector.split(',').map((x) => x.trim()).includes('.budget-bar-row__fill[data-texture="hatch"]') && /background-image:/.test(r.body));
  assert.ok(fill, 'Schraffur-Regel fehlt');
  assert.match(fill.body, /linear-gradient\(\s*to bottom right,/);
  assert.doesNotMatch(fill.body, /linear-gradient\(\s*-?[\d.]+(deg|turn|rad)/);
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
test('D8: Veraenderungen im Budget sind Sekundaerfarbe, Rot erst am ueberschrittenen Plan', () => {
  const src = withoutCommentsKeepingLines(stats);
  const calls = [...src.matchAll(/trendTemplate\(\{[^}]*\}\)/g)].map((m) => m[0]);
  assert.ok(calls.length >= 2, `die Statistik ruft trendTemplate nicht mehr: ${calls.length}`);
  for (const call of calls) assert.doesNotMatch(call, /betterWhen/, `${call}: ein Delta traegt keine Valenzfarbe`);
  // Die Vorlage selbst (budget/format.ts) faerbt ohne Valenz: betterWhen ist fest null.
  assert.match(budgetPartSource('format.ts'), /metric-card__trend--\$\{trendValence\(delta, null\)\}/,
    'trendTemplate faerbt das Delta nicht nach Valenz');
  const own = withoutCommentsKeepingLines(budget);
  // Bis zur naechsten Funktion: seit dem Schnitt (budget/) steht formatEntryDate in einem anderen Teil.
  const from = own.indexOf('function renderTrend(');
  const trend = own.slice(from, from + 1 + own.slice(from + 1).search(/\n(?:export )?(?:async )?function /));
  assert.ok(trend.length > 50, 'renderTrend nicht gefunden');
  assert.doesNotMatch(trend, /betterWhen/, 'die Kennzahlkarten faerben ihr Delta nicht mehr nach Valenz');
  // Der ueberschrittene Plan: Klasse am "von"-Text, Rot in der Regel dazu.
  assert.match(src, /budget-bar-row__of\$\{over \? ' budget-bar-row__of--over' : ''\}/, 'der Plan sagt, wenn er ueberschritten ist');
  assert.match(src, /const over = target != null && target > 0 && Math\.abs\(r\.amount\) > target;/);
  const rule = [...eachRule(budgetCss)].find((r) => r.selector.trim() === '.budget-bar-row__of--over');
  assert.ok(rule, '.budget-bar-row__of--over fehlt in budget.css');
  assert.match(rule.body, /color:\s*var\(--color-danger\)/);
});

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

/* "DU SCHULDEST 24,14 €" IN ROT. Eine offene Position in einer geteilten
 * Gruppe ist Alltag, kein Fehler - die Karte und die Kurzzeile tragen sie in
 * Textfarbe; "Du bekommst" darf gruen bleiben wie eine Einnahme (D8). */
test('D8: eine Schuld in der Aufteilung ist Textfarbe', () => {
  const src = withoutCommentsKeepingLines(splitExpenses);
  assert.doesNotMatch(src, /owing\.length \? ' metric-card--negative'/, 'die Schuld-Karte traegt kein Rot');
  assert.doesNotMatch(src, /tone: owing\.length \? 'negative'/, 'die Kurzzeile traegt kein Rot');
});

// R21 S7 (Critique a4): der Plan begann mobil mit der 117px-Aufforderung
// "Sparziel festlegen" vor dem ersten Kategorie-Budget (y 266 statt 129). Ein
// gesetztes Ziel ist Zustand und steht vorn; die Aufforderung hinter den
// Kategorien. Breit setzt das Raster sie in die Seitenspalte (`dense`).
test('R21 S7: der Plan beginnt mit den Kategorien, die Sparziel-Aufforderung steht dahinter', () => {
  const body = plans.slice(plans.indexOf('function renderBody('), plans.indexOf('function renderSavingsCard('));
  const goal = body.indexOf('${d.savings ? renderSavingsCard(d.savings) : nothing}');
  const section = body.indexOf('<div class="budget-plan__section">');
  const prompt = body.indexOf('${d.savings ? nothing : renderSavingsCard(d.savings)}');
  assert.ok(goal >= 0 && goal < section, 'ein gesetztes Sparziel steht vor den Kategorien');
  assert.ok(prompt > body.indexOf('id="budget-plan-rows"'), 'die Aufforderung steht hinter den Kategorien');
  const dense = [...eachRule(budgetCss)].find((r) => r.selector.trim() === '#budget-plan-body' && /grid-auto-flow:\s*row dense/.test(r.body));
  assert.ok(dense, 'breit fuellt das Raster die Seitenspalte trotzdem von oben');
});

// R21 S7 (D9 "Abonnements in die Budget-Bahn"): die Abo-Liste lief 1124px breit
// (Name x 308 -> Betrag x 1312 = 1000px Blickweg). Ab 960px Budget-Flaeche
// dieselbe Zweispalte wie Uebersicht und Plan: Liste auf dem Lesemass (720),
// rechts die Kennzahlleiste mit einer Karte je Zeile und die Diagramme.
test('R21 S7 / R24 E2: die Abos stehen in der Bahn - Kurzzeile und Liste links, Diagramme rechts', () => {
  const css = read('../public/styles/subscriptions.css');
  const lane = [...eachRule(css)].filter((r) => r.at.some((a) => /@container budget-page \(min-width: 960px\)/.test(a)));
  const page = lane.find((r) => r.selector.trim() === '.budget-page .subscriptions-page');
  assert.match(page?.body ?? '', /display:\s*grid/);
  assert.match(page.body, /minmax\(0, var\(--layout-reading\)\)/, 'die Liste steht auf dem Lesemass');
  assert.match(page.body, /var\(--budget-rail-max\)/, 'rechts die Seitenspalte des Budgets');
  const list = lane.find((r) => r.selector.trim() === '.budget-page .subscriptions-list-section');
  assert.match(list?.body ?? '', /grid-column:\s*1/);
  assert.match(list.body, /grid-row:\s*2/, 'die Liste unter der Kurzzeile');
  const summary = lane.find((r) => r.selector.trim() === '.budget-page .subscriptions-summary');
  assert.match(summary?.body ?? '', /grid-column:\s*1/, 'die Kennzahl steht oben in der Bahn, nicht in der Seitenspalte');
  assert.match(summary.body, /grid-row:\s*1/);
  const analytics = lane.find((r) => r.selector.trim() === '.budget-page #subscriptions-analytics');
  assert.match(analytics?.body ?? '', /grid-column:\s*2/, 'die Seitenspalte traegt die Zweitansichten');
  assert.equal(lane.find((r) => r.selector.trim() === '.budget-page .subscriptions-summary > .metric-grid'), undefined, 'kein Kennzahlturm mehr');
});

// R21 S7 (D9 "Aufteilen: Gruppenwahl zuerst, Kennzahl im Gruppenkopf, Hover !=
// Aktiv"): mobil stand "Du schuldest 24,14 €" vor der Gruppenwahl, breit eine
// eigene Kartenreihe ueber Gruppenliste und Gruppe (41px Luft unter den
// Reitern statt 25), und Hover trug dieselbe Toenung wie die gewaehlte Gruppe.
test('R21 S7: Aufteilung - Gruppenwahl zuerst, die Kennzahl in der Spalte der Gruppe, Hover ist nicht Auswahl', () => {
  const src = withoutHtmlComments(splitExpenses);
  const layout = src.indexOf('<div class="split-layout">');
  const panel = src.indexOf('<aside class="split-groups-panel">');
  const column = src.indexOf('<div class="split-main-column">');
  const glance = src.indexOf('<div id="split-glance">');
  const summary = src.indexOf('id="split-summary"');
  const main = src.indexOf('<div class="split-main" id="split-main"');
  assert.ok(layout >= 0 && layout < panel && panel < column, 'die Gruppenwahl steht vorn');
  assert.ok(column < glance && glance < summary && summary < main, 'Kurzzeile und Kennzahlen stehen in der Spalte der Gruppe, vor ihrem Kopf');
  const css = read('../public/styles/split-expenses.css');
  const rules = [...eachRule(css)];
  assert.ok(!rules.some((r) => /\.split-group:hover/.test(r.selector) && /split-group--active/.test(r.selector) && !/:not\(/.test(r.selector)),
    'Hover und Auswahl teilen sich keine Regel');
  const hover = rules.find((r) => /\.split-group:not\(\.split-group--active\):hover/.test(r.selector));
  assert.ok(hover && hover.at.some((a) => /hover:\s*hover/.test(a)), 'Hover nur, wo es Hover gibt');
  assert.match(hover.body, /var\(--color-surface-hover\)/, 'Hover ist die neutrale Zeilenflaeche');
});

// --------------------------------------------------------
// Pfeiltasten am Zeitraum-Stepper (Critique R21, Persona Alex): wer auf einem
// Pfeil, dem Wert oder "Aktuell" steht, blaettert mit Links/Rechts - die
// Taste, die auf den Knopf zeigt (RTL gespiegelt). Ausgeloest wird der Knopf.
// --------------------------------------------------------
test('Zeitraum-Stepper: Links/Rechts loesen den Pfeil aus, RTL gespiegelt, mit Modifikator nichts', async () => {
  const { wirePeriodArrowKeys, periodArrowKeys } = await import('../public/utils/period-stepper.js');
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
  // Und das Budget haengt ihn an seinen Stepper, mit angesagten Tasten.
  const budget = pageSource('budget');
  assert.match(budget, /wirePeriodArrowKeys\(_container\.querySelector\('#budget-prev'\)\?\.parentElement \?\? null\)/);
  assert.match(budget, /prev: \{ id: 'budget-prev', label: t\('budget\.prevMonth'\), keys: keys\.prev \}/);
});

// Critique R22 (D4, a4 P2 Reiter-Skelett): Abos und Aufteilung bauten Kurzzeile
// und Kennzahlkarten erst mit den Daten; der leere Slot liess die Liste beim
// Eintreffen nach unten rutschen - nach dem Reiterwechsel gemessen mobil 0,0996
// (Abos) und 0,060 (Aufteilung), Laptop 0,025; CLS schweigt dazu, weil der
// Sprung einer Eingabe folgt. Der Slot steht jetzt ab dem ersten Bild in seiner
// Form: dasselbe Markup, Platzhaltertext in `.skeleton-text`.
test('R22 D4: Abos und Aufteilung tragen den Kennzahl-Slot ab dem ersten Bild in Zielform', async () => {
  const { metricGlanceHtml, metricGlanceSkeletonHtml, metricCardsSkeletonHtml } = await import('../public/utils/metric-glance.js');
  const classesOf = (html) => [...html.matchAll(/class="([^"]+)"/g)].map((m) => m[1].split(/\s+/).filter((c) => !/^(skeleton|skeleton-text|icon-sm)$/.test(c)).join(' ')).filter(Boolean);
  // Dieselben Bauteile wie die echte Zeile - die Hoehe kommt aus denselben Regeln.
  const real = metricGlanceHtml({ id: 'x', controls: 'y', expanded: false, label: 'a', value: '113,60 €', lead: true, flows: [{ label: 'b' }] });
  const skeleton = metricGlanceSkeletonHtml({ lead: true });
  for (const cls of ['row-carrier budget-glance budget-glance--lead', 'budget-glance__lead', 'budget-glance__label', 'budget-glance__flows', 'budget-glance__flow']) {
    assert.ok(classesOf(real).includes(cls), `Gegenprobe: die echte Zeile traegt ${cls} nicht mehr`);
    assert.ok(classesOf(skeleton).includes(cls), `das Skelett der Kurzzeile hat ${cls} nicht`);
  }
  assert.match(skeleton, /aria-hidden="true"/);
  assert.equal((metricCardsSkeletonHtml(2, { note: false, tag: 'div' }).match(/<div class="metric-card"/g) ?? []).length, 2);

  const subs = withoutCommentsKeepingLines(pageSource('subscriptions'));
  assert.match(subs, /<div class="subscriptions-summary" id="subscriptions-summary">\$\{[^}]*\}\$\{foreign\(metricGlanceSkeletonHtml\(\{ lead: true, controls: false, flows: 2, everywhere: true \}\)\)\}\s*<\/div>/,
    'Abos: der Kennzahl-Slot steht leer, bis die Daten kommen - seit R24 E2 als statische Zeile in jeder Breite');
  assert.match(metricGlanceSkeletonHtml({ lead: true, controls: false, everywhere: true }), /budget-glance--everywhere/, 'das Skelett steht in derselben Breite wie die Zeile');
  const split = withoutCommentsKeepingLines(pageSource('split-expenses'));
  assert.match(split, /<div id="split-glance">\$\{[^}]*foreign\(metricGlanceSkeletonHtml\(\)\)\}<\/div>/, 'Aufteilung: die Kurzzeile steht leer, bis die Daten kommen');
  // EINE Karte seit R22 (D9: eine Saldo-Aussage).
  assert.match(split, /id="split-summary">\$\{foreign\(metricCardsSkeletonHtml\(1, \{ note: false, tag: 'div' \}\)\)\}<\/section>/, 'Aufteilung: die Kennzahlkarte steht leer, bis die Daten kommen');
  const layout = read('../public/styles/layout.css');
  const rule = [...eachRule(layout)].find((r) => r.selector.trim() === '.skeleton-text');
  assert.match(rule?.body ?? '', /color:\s*transparent/, 'der Platzhaltertext ist lesbar');
  assert.doesNotMatch(rule?.body ?? '', /display:/, 'der Platzhalter bleibt inline - sonst aendert er die Zeilenbox');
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

// Critique R22 (D9, a4 P2): der Journal-Punkt sagte das Vorzeichen
// (`--expenses` immer grau), waehrend dieselbe Kategorie in Balken und Ring
// ihre Farbe trug. Jetzt kommt sie aus derselben Zuordnung; schraffierte
// Serien tragen die Textur als Ring mit Kern, Einnahmen bleiben gruen.
test('R22 D9: der Punkt einer Ausgabe traegt die Farbe ihrer Kategorie, wie Balken und Ring', async () => {
  const colors = await import('../public/utils/budget-category-colors.js');
  const vorher = { ...budgetUi.state };
  const cats = ['housing', 'food', 'c3', 'c4', 'c5', 'shop', 'c7'].map((key) => ({ key, name: key }));
  try {
    Object.assign(budgetUi.state, {
      month: '2000-01', responsibleFilterId: null, groupByResponsible: false, ledgerQuery: '', ledgerResults: null,
      plannedExpandedMonth: null, categoryFilter: null, accounts: [],
      meta: { ...vorher.meta, expenseCategories: cats, incomeCategories: [{ key: 'salary', name: 'Gehalt' }] },
      summary: { byCategory: [{ category: 'housing', expenses: -900 }, { category: 'shop', expenses: -50 }] },
      entries: [
        zeile({ id: 1, title: 'Miete', amount: -900, category: 'housing', date: '2000-01-02' }),
        zeile({ id: 2, title: 'Schuhe', amount: -50, category: 'shop', date: '2000-01-03' }),
        zeile({ id: 3, title: 'Lohn', amount: 2000, category: 'salary', date: '2000-01-04' }),
        // Suchtreffer aus einem anderen Monat: keine Ausgabe im Zeitraum, Farbe aus der Katalogstelle.
        zeile({ id: 4, title: 'Brot', amount: -3, category: 'food', date: '2000-01-05' }),
      ],
    });
    const html = budgetUi.renderEntries();
    const punkt = (id) => new RegExp(`data-id="${id}">\\s*<div class="budget-entry__indicator ([^"]+)"([^>]*)>`).exec(html);
    const index = colors.categoryColorIndex(budgetUi.state.summary.byCategory, cats.map((c) => c.key));
    assert.match(punkt(1)[2], new RegExp(`style="--entry-color:${colors.categoryColor(index, 'housing').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`), 'Miete in der Farbe von Wohnen');
    assert.doesNotMatch(punkt(1)[2], /data-texture/);
    assert.equal(colors.categoryTexture(index, 'shop'), 'hatch', 'Vorbedingung: Stelle 6 ist eine schraffierte Serie');
    assert.match(punkt(2)[2], /data-texture="hatch"/, 'die schraffierte Serie traegt ihre Textur auch im Punkt');
    assert.match(punkt(3)[1], /--income/);
    assert.equal(punkt(3)[2], '', 'eine Einnahme hat keine Serienfarbe');
    assert.match(punkt(4)[2], /--entry-color:var\(--chart-series-2\)/, 'ohne Ausgabe im Zeitraum: die Farbe der Katalogstelle');
    const css = readFileSync(new URL('../public/styles/budget.css', import.meta.url), 'utf8');
    const rule = [...eachRule(css)].find((r) => r.selector.trim() === '.budget-entry__indicator--expenses');
    assert.match(rule?.body ?? '', /background-color:\s*var\(--entry-color,\s*var\(--color-text-tertiary\)\)/, 'der Punkt malt die Kategoriefarbe');
  } finally {
    Object.assign(budgetUi.state, vorher);
  }
});

// Critique R22 (D9, a4 P2 "drei Dialekte am Zeilenanfang"): Konten (40px,
// Rand, 14/45 % als Literal), Abos (40px auf deckender Flaeche) und Ausgaben
// der Aufteilung (42px grau ohne Rand) trugen je eine eigene Kachel. Jetzt EINE
// Bauform `.budget-tile`; die Module setzen nur noch die Farbe.
test('R22 D9: Konto, Abo und Ausgabe der Aufteilung beginnen mit derselben Lead-Kachel', () => {
  const css = read('../public/styles/budget.css');
  const tile = [...eachRule(css)].find((r) => r.selector.trim() === '.budget-tile');
  assert.ok(tile, 'die Lead-Kachel ist EINE Regel in budget.css');
  assert.match(tile.body, /inline-size:\s*var\(--target-md\)/);
  assert.match(tile.body, /var\(--tile-color, var\(--color-text-tertiary\)\) var\(--tint-surface\)/, 'Flaeche aus der Toenungsstufe, neutral ohne Farbe');
  assert.match(tile.body, /color:\s*var\(--color-text-primary\)/, 'Zeichen und Schrift aus dem Text-Token - Kontrast haengt nicht an der Datenlage');
  const own = {
    'budget.css': ['.budget-account__icon'],
    'subscriptions.css': ['.subscription-card__brand'],
    'split-expenses.css': ['.split-expense__icon', '.split-group__avatar'],
  };
  for (const [file, selectors] of Object.entries(own)) {
    const rules = [...eachRule(read(`../public/styles/${file}`))];
    for (const sel of selectors) {
      for (const r of rules.filter((x) => x.selector.split(',').some((part) => part.trim() === sel))) {
        assert.doesNotMatch(r.body, /\b(?:width|height|background|border)\s*:/, `${file} ${sel}: die Form gehoert der Lead-Kachel`);
      }
    }
  }
  assert.match(pageSource('budget'), /class="budget-account__icon budget-tile"/);
  assert.match(pageSource('subscriptions'), /class="subscription-card__brand budget-tile"/);
  const split = pageSource('split-expenses');
  // Seit R24 (E12) tragen Ausgabe, Serie und Summe je Kategorie den PUNKT der
  // Budget-Kategorie wie das Journal, keine Icon-Mulde mehr.
  assert.doesNotMatch(split, /split-expense__icon/);
  assert.equal((split.match(/\$\{categoryDot\(/g) ?? []).length, 3, 'Ausgabe, Serie und Summe je Kategorie tragen den Punkt ihrer Budget-Kategorie');
  assert.equal((split.match(/class="split-group__avatar budget-tile"/g) ?? []).length, 2);
});

// Critique R22 (aus S2 gemessen, a4 Klein): der Kopf-Slot wuchs fuer die Notiz
// der Reiter ohne Zeitraum auf die freie Zeile (mobil 192 -> 206px, Tablet 240 ->
// 642px) - der Reiterwechsel schob ihn (0,0005 / 0,012). Und am Desktop stand
// "Alle Darlehen" mittig im 780px-Slot statt dort, wo der Monat beginnt.
test('R22: die Kopfnotiz haelt die Breite des Steppers und beginnt am Desktop am Slot-Anfang', () => {
  const NOTE_SLOT = '.page-toolbar.page-toolbar--period-inline.page-toolbar--wrap:not(.page-toolbar--in-group) > .budget-nav__month:has(.budget-nav__note:not([hidden]))';
  const rules = [...eachRule(budgetCss)].filter((r) => r.selector.trim() === NOTE_SLOT);
  const tablet = rules.find((r) => r.at.some((a) => /max-width:\s*1023px/.test(a)) && /flex:/.test(r.body));
  assert.ok(tablet, 'die Tablet-Regel des Notiz-Slots fehlt');
  assert.match(tablet.body, /flex:\s*0 0 auto/, 'der Slot waechst nicht in die freie Zeile');
  assert.match(tablet.body, /inline-size:\s*calc\(var\(--target-base\) \* 2 \+ var\(--space-12\) \* 3\)/, 'so breit wie Pfeil + 144px-Label + Pfeil');
  const phone = rules.find((r) => r.at.some((a) => /max-width:\s*767px/.test(a)));
  assert.match(phone?.body ?? '', /inline-size:\s*calc\(var\(--target-base\) \* 2 \+ var\(--space-12\) \* 2\)/, 'mobil so breit wie das 96px-Label');
  assert.ok(rules.indexOf(phone) > rules.indexOf(tablet), 'die Telefonregel steht nach der Tablet-Regel');
  const note = [...eachRule(budgetCss)].find((r) => r.selector.trim() === '.budget-nav__note' && !r.at.length);
  assert.match(note.body, /text-align:\s*start/, 'am Desktop beginnt die Notiz, wo der Monat beginnt');
});

// Critique R22 (D9, a4 Klein "Darlehen Restschuld doppelt"): die Karte eines
// verzinsten Darlehens begann mit dem Versal-Eyebrow "RESTSCHULD" ueber der
// Zahl - direkt neben der Kennzahl "Restschuld" der Seitenleiste. Jetzt zuerst
// die Zahl, das Etikett leise am Anfang der Bezugszeile.
test('R22 D9: die Darlehenskarte fuehrt mit der Zahl, "Restschuld" steht in der Bezugszeile', () => {
  const karte = budgetUi.renderLoanCard({
    id: 3, title: 'Haus', borrower: 'Bank', direction: 'borrowed', status: 'active',
    total_amount: 250000, remaining_amount: 230000, remaining_principal: 174644.93, paid_amount: 12915,
    paid_installments: 14, installment_count: 312, next_due_month: '2026-10', is_settled: 0, payments: [],
    interest: { principal: 180000, monthly_payment: 922.5, mode: 'fixed', fixed_rate: 3.65 },
  });
  const amounts = /<div class="budget-loan-card__amounts">([\s\S]*?)<\/div>/.exec(karte)[1];
  const zahl = amounts.indexOf('<strong>');
  const etikett = amounts.indexOf('budget-loan-card__amount-label');
  assert.ok(zahl >= 0 && etikett > zahl, 'die Zahl steht vor dem Etikett');
  assert.match(amounts, /<span><span class="budget-loan-card__amount-label">budget\.loanRemainingPrincipal<\/span> · budget\.loanRemainingOf/, 'Etikett und Bezugsgroesse in EINER Zeile');
  const rule = [...eachRule(budgetCss)].find((r) => r.selector.includes('.budget-loan-card__amount-label'));
  assert.doesNotMatch(rule?.body ?? '', /text-transform|letter-spacing/, 'kein Versal-Eyebrow');
  assert.match(rule?.body ?? '', /display:\s*inline/, 'im Fluss der Bezugszeile (`.budget-loan-card__amounts span` ist sonst block)');
});

// Critique R22 (D9, a4 Klein): die Kennzahl-Spalte der Abos begann 12px unter
// der Werkzeuglinie der Liste (padding-block der Kennzahl-Zeile) und streckte
// ihre Karten per 1fr auf gleiche Hoehe. Gemessen 1280: Karten y 141 -> 129,
// Hoehen 110/110/110 -> 110/85/85 - wie die Spalte der Darlehen.
// Critique R22 (D9, a4 Klein): der Betrag stand ohne Waehrung im Feld, und das
// Konto lag am Telefon unter dem Fuss (390x844: Feld y 798, Fuss 758) -
// nachher Datum und Konto in einer Zeile, Feld y 718 im ersten Bild.
test('R22 D9: der Buchungsbetrag traegt seine Waehrung, Datum und Konto teilen eine Zeile', async () => {
  const { currencySymbol } = await import('../public/utils/money.js');
  assert.equal(currencySymbol('EUR'), '€');
  assert.equal(currencySymbol('XYZ'), 'XYZ', 'unbekannt: der Code');
  const html = buchungsDialog({ mode: 'edit', entry: { id: 4, title: 'REWE', amount: -40, category: 'food', subcategory: 'groceries', date: '2026-06-03', account_id: 1 } },
    { currency: 'EUR', accounts: [{ id: 1, name: 'Giro' }] }).content;
  // Reihenfolge frei: lit setzt die Attribute von amountAttrs hinter die statischen.
  assert.match(html, /<div class="budget-amount-field">\s*<input (?=[^>]*class="form-input budget-amount-input")(?=[^>]*id="bm-amount")(?=[^>]*type="text")(?=[^>]*inputmode="decimal")(?=[^>]*aria-describedby="bm-amount-unit")[^>]*>\s*<span class="budget-amount-field__unit" id="bm-amount-unit">€<\/span>/);
  const pair = /<div class="budget-entry-pair js-entry-field">([\s\S]*?)<div class="js-entry-field">/.exec(html)?.[1] ?? '';
  assert.match(pair, /id="bm-date"/, 'das Datum steht in der Zeile');
  assert.match(pair, /id="bm-account"/, 'das Konto daneben');
  const css = read('../public/styles/budget.css');
  const unit = [...eachRule(css)].find((r) => r.selector.trim() === '.budget-amount-field__unit');
  assert.match(unit?.body ?? '', /pointer-events:\s*none/, 'der Tipp auf das Zeichen trifft das Feld');
  const row = [...eachRule(css)].find((r) => r.selector.trim() === '.budget-entry-pair');
  assert.match(row?.body ?? '', /grid-template-columns:\s*repeat\(auto-fit/);
});

// Critique R22 (D9, a4 P2 "drei Dialekte ... Dialoge"): der Abo-Dialog stand
// in grauen Wells mit Modulton-Zeichen an jedem Abschnittstitel - Buchung und
// Inventar flach. Jetzt flach: Haarlinie zwischen Abschnitten, leiser Titel.
test('R22 D9: der Abo-Dialog ist flach gruppiert wie Buchung und Inventar', () => {
  const css = read('../public/styles/subscriptions.css');
  const section = [...eachRule(css)].find((r) => r.selector.trim() === '.subscription-form__section');
  assert.doesNotMatch(section?.body ?? '', /background:\s*var\(--color-fill-well\)/, 'kein Well');
  assert.match(section?.body ?? '', /padding:\s*0/);
  const next = [...eachRule(css)].find((r) => r.selector.trim() === '.subscription-form__section + .subscription-form__section');
  assert.match(next?.body ?? '', /border-block-start:\s*var\(--space-px\) solid var\(--color-border-subtle\)/, 'eine Haarlinie trennt die Abschnitte');
  const src = pageSource('subscriptions');
  assert.doesNotMatch(src, /<h3><i data-lucide=/, 'kein Zeichen am Abschnittstitel');
  assert.equal((src.match(/<h3 class="subscription-form__title">/g) ?? []).length, 4);
});

// Sammel-Ticket R22-F, F4.4: "Umbuchung" stiess am Telefon an die Segmentkante.
// Gleich breite Spalten (`minmax(0, 1fr)`) gaben dem Wort 78,5px fuer 80,5px
// Text (390x844; it/es/pt/vi 3-5px ueber die Leiste hinaus). Gemessen nachher:
// de 9px, pt 5,7px Abstand zur Kante, am Laptop weiter vier gleiche Segmente.
test('F4.4: der Buchungstyp ist nie schmaler als sein Wort, im schmalen Dialog gibt das Polster nach', () => {
  const rules = [...eachRule(read('../public/styles/budget.css'))];
  const toggle = rules.find((r) => r.at.length === 0 && r.selector.trim() === '.budget-type-toggle');
  assert.match(toggle?.body ?? '', /grid-auto-columns:\s*minmax\(max-content,\s*1fr\)/, 'gleich breite Spalten schneiden das laengste Wort');
  const narrow = rules.filter((r) => r.at.some((a) => /@container modal-body \(max-width: 480px\)/.test(a)));
  const item = narrow.find((r) => r.selector.trim() === '.budget-type-toggle .segmented__item');
  assert.match(item?.body ?? '', /padding-inline:\s*var\(--space-1h\)/);
  assert.doesNotMatch(item?.body ?? '', /font-size/, 'die Schrift bleibt 14px (D8)');
  const gap = narrow.find((r) => r.selector.trim() === '.budget-type-toggle');
  assert.match(gap?.body ?? '', /gap:\s*var\(--space-0h\)/);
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
  const { amountProblemText } = await import('/utils/amount-field.js');
  const precision = (digits) => amountProblemText('precision', 'EUR', { digits });
  assert.notEqual(precision(3), precision(2), 'die Stellen des Servers bestimmen den Schritt');
  assert.equal(amountProblemText('precision', 'EUR'), amountProblemText('precision', 'EUR', {}), 'ohne Stellen die der Waehrung');
  const rewards = withoutComments(pageSource('rewards'));
  assert.doesNotMatch(rewards, /function moneyAmountProblemText/, 'kein zweiter Baustein in den Belohnungen');
  assert.match(rewards, /amountProblemText\(problem, moneyCurrencyCode\(ctx\), \{ digits: moneyDigits\(ctx\) \}\)/);
});

// R23 S11 (Rest aus S7, D11): "Faellig in 140 Tagen" verlangte Kopfrechnen.
// Bis 30 Tage genau, darueber die grobe Stufe wie jeder Abstand der App.
test('R23: die Abo-Faelligkeit nennt ueber einen Monat Wochen, Monate oder Jahre', async () => {
  const { __test: abos } = /** @type {any} */ (await import('../public/pages/subscriptions/index.ts'));
  const { todayKey } = await import('/shared/date.js');
  const { addLocalDays } = await import('/shared/date.js');
  const { daysFromTodayText } = await import('/utils/date-format.js');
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
  const { readFileSync, readdirSync } = await import('node:fs');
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
  const { transferFieldsHtml, wireTransferForm } = await import('../public/pages/budget/dialogs/transfer.ts');
  const accounts = [{ id: 1, name: 'Giro', currency: 'EUR' }, { id: 2, name: 'Spar', currency: 'EUR' }];
  const html = markupOf(transferFieldsHtml({ accounts, categories: [{ key: 'financial_other', name: 'F' }], month: '2026-10', currency: 'EUR', budgetMode: 'shared' }));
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

test('R24: der Typwechsel im Buchungsdialog haelt die Hoehe (kein Oberkantensprung), das Darlehen legt Titel, Konto, Waehrung, Notizen hinter "Weitere Angaben"', () => {
  const src = withoutComments(budget);
  assert.match(src, /const setType = \(type\) => \{\n\s*if \(type !== currentType\) holdHeight\(\);/);
  assert.match(src, /sheet\.style\.minBlockSize = `\$\{Math\.round\(height\)\}px`/);
  const loan = src.slice(src.indexOf('function loanFormFieldsHtml('), src.indexOf('function wireLoanFormFields('));
  const more = loan.slice(loan.indexOf('${advancedSectionMarkup(html`'));
  for (const teil of ['loanTitleFieldHtml(loan)', 'loanAccountFieldHtml(loan)', 'loanCurrencyFieldsHtml(loan)', 'id="lm-notes"']) {
    assert.ok(more.includes(teil), `${teil} steht hinter "Weitere Angaben"`);
  }
  assert.match(more, /hint: t\('budget\.loanMoreDetailsHint'\), open: more/);
  assert.ok(loan.indexOf('loanIdentityFieldsHtml(loan)') < loan.indexOf('id="lm-manual-fields"'), 'Richtung und Person zuerst');
});

// DER FOKUS KOMMT NACH DEM SCHLIESSEN ZURUECK (Stufe C, Budget PR 2b): ein Dialog,
// der nach dem Speichern oder Loeschen zugeht, laesst den Fokus sonst auf <body>
// fallen, und ein Neuaufbau aus dem Werkzeug-Menue nimmt den Knopf mit, der ihn
// trug. Der Audit-Guard sieht nur, ob die Datei refocusAfterRender() ueberhaupt
// ruft - ein einzelner fehlender Ruf fiel dort durch (Mutanten zu #3343).
test('Budget-Dialoge und Listenmenue geben den Fokus nach dem Neuaufbau zurueck', () => {
  const transfer = withoutCommentsKeepingLines(budgetPartSource('dialogs/transfer.ts'));
  assert.match(transfer, /await closeModal\(\{ force: true, context \}\); await onSaved\(\); refocusAfterRender\(\);/, 'Umbuchung speichern');
  assert.match(transfer, /await onDelete\(transfer!?\.id\); refocusAfterRender\(\);/, 'Umbuchung loeschen');
  const entryForm = withoutCommentsKeepingLines(budgetPartSource('dialogs/entry-form.ts'));
  assert.match(entryForm, /await deleteEntry\(entry!?\.id\);\s*refocusAfterRender\(\);/, 'Eintrag loeschen');
  const body = withoutCommentsKeepingLines(budgetPartSource('views/body.ts'));
  const listTools = body.match(/renderBody\(\);\s*budgetMod\._container!?\.querySelector(?:<HTMLElement>)?\('\.budget-list-tools'\)\?\.focus\(\);/g) ?? [];
  assert.equal(listTools.length, 2, 'Sortierung/Konto und Gruppierung fokussieren das Werkzeug-Menue');
  assert.match(body, /renderBody\(\);\s*if \(from === 'accounts'\) budgetMod\._container!?\.querySelector(?:<HTMLElement>)?\('#budget-body'\)\?\.focus\(\);/, 'Kontofilter zurueck in die Konten');
});

test('Budget-Trendzeile: trendTemplate zeichnet dasselbe Markup wie trendMarkup (Paritaet)', async () => {
  const { trendTemplate } = await import('../public/pages/budget/format.ts');
  const { trendMarkup } = await import('../public/utils/metric-card.js');
  const { esc } = await import('../public/utils/html.js');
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
