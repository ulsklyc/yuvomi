/**
 * Tests: Kategorie-Einklappen und Sammelaktions-Automat des Einkaufs (#1039)
 * Modul: /public/pages/shopping.js
 *
 * WARUM ALS VERHALTENSTEST: eine Textprobe auf `localStorage.setItem` oder
 * `setTimeout` bliebe gruen, auch wenn die Speicherung falsch scopt oder die
 * Frist bei jedem weiteren Treffer neu startet - genau die Fehlerklasse, die
 * dieses Ticket beheben soll. Getrieben werden deshalb die echten exportierten
 * Funktionen (`__test`), mit dem kleinstmoeglichen DOM-Stub: shopping.js
 * importiert am Modulkopf mehrere echte Browser-Module (u.a.
 * category-manager.js, ein Custom Element), die ohne `customElements`/
 * `HTMLElement`/`document` beim Laden selbst schon werfen - der Stub unten
 * deckt genau das ab, nichts, was das Modul beim Rendern einer Seite bräuchte.
 *
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-shopping-ux.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageSource } from './page-files.js';
import { markupOf, mountedMarkup } from './lit-markup.js';
import { sheet, token, elementOf, PHONE, DESKTOP } from './css-cascade.js';

global.HTMLElement = class HTMLElement {};
global.customElements = { define() {}, get() { return undefined; } };

/** Sammelaktions-Schicht: zeichnet nichts, merkt aber ihre Listener - genug,
 *  um Hover/Fokus-Ende so auszuloesen, wie es der echte Browser täte.
 *  `replaceChildren` zaehlt ihre Aufrufe: Pantry und Kontakte teilen sich
 *  dieselbe Schicht, und ein Test unten prueft, dass eine fremde (oder
 *  laengst verlassene) Sammelaktion sie nicht versehentlich leert. */
function makeBulkPillLayer() {
  const handlers = {};
  return {
    dataset: {},
    contains: () => false,
    addEventListener(type, handler) { handlers[type] = handler; },
    replaceChildren() { this.replaceChildrenCalls = (this.replaceChildrenCalls ?? 0) + 1; },
    replaceChildrenCalls: 0,
    querySelector: () => null,
    fire(type, evt = {}) { handlers[type]?.(evt); },
  };
}
const bulkPillLayer = makeBulkPillLayer();

global.window = {
  matchMedia: () => ({ matches: false }),
  addEventListener() {},
  yuvomi: {},
};
global.document = {
  getElementById: (id) => (id === 'bulk-pill-layer' ? bulkPillLayer : null),
  createElement: () => Object.assign(new global.HTMLElement(), {
    style: {}, setAttribute() {}, appendChild() {}, addEventListener() {},
    classList: { add() {}, remove() {}, toggle() {} },
  }),
  addEventListener() {},
  documentElement: { lang: 'de' },
};

// In-Memory-`localStorage`, wie es der Browser-Loader fuer keine der beiden
// Funktionen mitbringt - shopping.js ruft sie direkt aus dem globalen Scope.
function makeMemoryStorage() {
  const data = new Map();
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
    removeItem: (k) => { data.delete(k); },
    clear: () => data.clear(),
  };
}
global.localStorage = makeMemoryStorage();

const { __test } = await import('../public/pages/shopping/index.ts');

function resetShoppingState() {
  // AUFRAEUMEN AM ANFANG. `_loadSeq` waechst global weiter, und eine
  // Wasserstandsmarke aus einem frueheren Fall verwirft sonst die Auffrischung
  // des naechsten - der Fall ist dann isoliert gruen und in der Suite rot.
  __test.intents.clear();
  __test.pendingRemovals.clear();
  __test.resetLoadOrderForTest();
  __test.state.items = [];
  __test.state.categories = [];
  // Ein Fehlerbild aus einem frueheren Fall (loadLists faengt selbst und
  // vermerkt es) liesse die Live-Aktualisierung des naechsten stumm bleiben.
  __test.state.listsError = null;
  __test.state.itemsError = null;
  __test.state.activeListId = 1;
  __test.state.currentUserId = 7;
  __test.state.collapsedCategories = new Set();
  __test.resetPillMachine();
  __test.setPillInteractingForTest(false);
  __test.setBulkPillHoldMsForTest(null);
  bulkPillLayer.replaceChildrenCalls = 0;
  global.localStorage.clear();
}

/** Kleinstes DOM, das toggleCategoryCollapse bedient: closest + ein Kind je Selektor. */
function makeCategoryGroup(key, { collapsed = false } = {}) {
  // `style` wie am echten Element: das Einklappen setzt waehrend der Bewegung
  // overflow und raeumt es danach (collapseOut() in utils/ux.js).
  const rowsEl = { hidden: collapsed, style: {} };
  const chevron = {
    _collapsed: collapsed,
    classList: {
      toggle(cls, on) { if (cls === 'list-group__chevron--collapsed') chevron._collapsed = on; },
    },
  };
  const groupEl = {
    _sel: '.list-group',
    querySelector(sel) {
      if (sel === '.row-carrier') return rowsEl;
      return null;
    },
  };
  const button = {
    dataset: { categoryToggle: key },
    _attrs: { 'aria-expanded': String(!collapsed) },
    setAttribute(k, v) { button._attrs[k] = v; },
    getAttribute(k) { return button._attrs[k] ?? null; },
    closest(sel) { return sel === '.list-group' ? groupEl : null; },
    querySelector(sel) { return sel === '.list-group__chevron' ? chevron : null; },
  };
  return { button, rowsEl, chevron };
}

// --------------------------------------------------------
// Kategorie-Einklappen: stabiler Schluessel
// --------------------------------------------------------

test('categoryStorageKey: bekannte Kategorie traegt ihre ID, nicht ihren Namen', () => {
  resetShoppingState();
  __test.state.categories = [{ id: 42, name: 'Obst & Gemüse', icon: 'apple' }];
  assert.equal(__test.categoryStorageKey('Obst & Gemüse'), 'id:42');

  // Rename-sicher: der Name aendert sich, die ID nicht - derselbe Schluessel.
  __test.state.categories[0].name = 'Frisches Obst & Gemüse';
  assert.equal(__test.categoryStorageKey('Frisches Obst & Gemüse'), 'id:42');
});

test('categoryStorageKey: unbekannte/geloeschte Kategorie faellt auf den normalisierten Namen zurueck', () => {
  resetShoppingState();
  __test.state.categories = [];
  assert.equal(__test.categoryStorageKey('Sonstiges'), 'name:sonstiges');
  assert.equal(__test.categoryStorageKey('  SONSTIGES  '), 'name:sonstiges');
});

// --------------------------------------------------------
// Kategorie-Einklappen: Speicherung, Scoping, Validierung
// --------------------------------------------------------

test('loadCollapsedCategories/saveCollapsedCategories: Rundreise ueber localStorage', () => {
  resetShoppingState();
  __test.saveCollapsedCategories(7, 1, new Set(['id:1', 'id:2']));
  const loaded = __test.loadCollapsedCategories(7, 1);
  assert.deepEqual([...loaded].sort(), ['id:1', 'id:2']);
});

test('loadCollapsedCategories: scoped je Nutzer UND je Liste - keine Ueberdeckung', () => {
  resetShoppingState();
  __test.saveCollapsedCategories(7, 1, new Set(['id:1']));

  // Anderer Nutzer, gleiche Liste: sieht nichts vom ersten.
  assert.deepEqual([...__test.loadCollapsedCategories(9, 1)], []);
  // Gleicher Nutzer, andere Liste: sieht ebenfalls nichts.
  assert.deepEqual([...__test.loadCollapsedCategories(7, 2)], []);
  // Genau dieselbe Kombination: sieht den gespeicherten Zustand.
  assert.deepEqual([...__test.loadCollapsedCategories(7, 1)], ['id:1']);
});

test('loadCollapsedCategories: kaputte/fremde Werte fallen sicher auf eine leere Menge zurueck', () => {
  resetShoppingState();
  const key = __test.collapsedCategoriesStorageKey(7, 1);

  global.localStorage.setItem(key, 'kein-json{{{');
  assert.deepEqual([...__test.loadCollapsedCategories(7, 1)], [], 'kaputtes JSON darf nicht werfen');

  global.localStorage.setItem(key, JSON.stringify({ version: 999, collapsed: ['id:1'] }));
  assert.deepEqual([...__test.loadCollapsedCategories(7, 1)], [], 'eine fremde Version darf nicht blind uebernommen werden');

  global.localStorage.setItem(key, JSON.stringify({ version: 1, collapsed: 'id:1' }));
  assert.deepEqual([...__test.loadCollapsedCategories(7, 1)], [], 'collapsed muss ein Array sein');
});

test('pruneCollapsedCategories: entfernt Schluessel geloeschter Kategorien, behaelt gueltige', () => {
  resetShoppingState();
  __test.state.categories = [{ id: 1, name: 'Obst', icon: 'apple' }];
  __test.state.collapsedCategories = new Set(['id:1', 'id:99', 'name:veraltet']);

  // Nur "Obst" (id:1) ist in der aktuell gerenderten Gruppierung noch da.
  __test.pruneCollapsedCategories([['Obst', [{ id: 100 }]]]);

  assert.deepEqual([...__test.state.collapsedCategories], ['id:1'],
    'id:99 (geloeschte Kategorie) und name:veraltet (verschwundene Unbekannt-Gruppe) muessen weg sein');
  // Und persistiert, nicht nur im Speicher veraendert:
  assert.deepEqual([...__test.loadCollapsedCategories(7, 1)], ['id:1']);
});

test('pruneCollapsedCategories: ruehrt nichts an, wenn alles noch gueltig ist (kein unnoetiger Schreibzugriff)', () => {
  resetShoppingState();
  __test.state.categories = [{ id: 1, name: 'Obst', icon: 'apple' }];
  __test.state.collapsedCategories = new Set(['id:1']);
  __test.saveCollapsedCategories(7, 1, new Set(['id:1']));

  __test.pruneCollapsedCategories([['Obst', [{ id: 100 }]]]);
  assert.deepEqual([...__test.state.collapsedCategories], ['id:1']);
});

// --------------------------------------------------------
// Kategorie-Einklappen: der Umschalter selbst
// --------------------------------------------------------

test('toggleCategoryCollapse: klappt zu, meldet aria-expanded/hidden/Chevron und speichert', async () => {
  resetShoppingState();
  const { button, rowsEl, chevron } = makeCategoryGroup('id:1', { collapsed: false });

  __test.toggleCategoryCollapse(button);
  // `hidden` faellt erst NACH dem Einklappen (Critique 2026-09-26, A3 P1-4) -
  // ohne Layout gibt es keine Bewegung, das Ende kommt im naechsten Tick.
  await new Promise((r) => setTimeout(r, 0));

  assert.equal(rowsEl.hidden, true, 'die Zeilen bleiben im DOM, werden aber ausgeblendet');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(chevron._collapsed, true);
  assert.deepEqual([...__test.state.collapsedCategories], ['id:1']);
  assert.deepEqual([...__test.loadCollapsedCategories(7, 1)], ['id:1'], 'persistiert sofort');
});

test('toggleCategoryCollapse: klappt wieder auf (Gegenprobe der Umkehrung)', () => {
  resetShoppingState();
  __test.state.collapsedCategories = new Set(['id:1']);
  const { button, rowsEl, chevron } = makeCategoryGroup('id:1', { collapsed: true });

  __test.toggleCategoryCollapse(button);

  assert.equal(rowsEl.hidden, false);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal(chevron._collapsed, false);
  assert.deepEqual([...__test.state.collapsedCategories], []);
});

test('toggleCategoryCollapse: eine neue Kategorie ist ohne Zutun aufgeklappt', () => {
  // Gespeichert wird nur, was EINGEKLAPPT ist (dieselbe Regel wie bei den
  // Aufgaben-Gruppen, #812) - eine frisch angelegte Kategorie taucht in keiner
  // gespeicherten Menge auf und ist damit automatisch offen.
  resetShoppingState();
  assert.equal(__test.state.collapsedCategories.has('id:123'), false);
});

// --------------------------------------------------------
// Sammelaktions-Pille: Zustandsautomat
// --------------------------------------------------------

const fakeContainer = () => ({ isConnected: true });

test('updateCheckedActions: vorbelegte (geladene) Artikel zeigen KEINE Pille', () => {
  // Das Kernversprechen von #1039: "pre-checked data does not create a
  // permanent pill" gilt nicht nur beim allerersten Seitenaufruf, sondern bei
  // jedem Nachladen (Listenwechsel) - deshalb hier ohne userChecked.
  resetShoppingState();
  __test.state.items = [{ id: 1, is_checked: 1 }, { id: 2, is_checked: 0 }];
  __test.updateCheckedActions(fakeContainer());
  assert.equal(__test.getPillPhaseForTest(), 'idle');
});

// --------------------------------------------------------
// Werkzeugmenue: die Abgehakt-Gruppe (Critique 2026-10-05, R16)
// --------------------------------------------------------
// "In den Vorrat" und "Abgehakt loeschen" lebten NUR in der Pille - fuenf
// Sekunden nach dem ersten Abhaken, danach unterdrueckt, bis die Zahl auf 0
// faellt. Wer zwanzig Artikel im Laden abhakt und zu Hause einraeumt, fand den
// Weg nicht wieder. Das Menue traegt ihn dauerhaft.

function toolActions(items) {
  return items.flatMap((item) => (item.group ? item.items : [item])).filter((i) => i.action).map((i) => i.action);
}

test('Werkzeugmenue: mit abgehakten Artikeln steht die Gruppe "Abgehakt" mit beiden Wegen vorn', () => {
  resetShoppingState();
  global.window.yuvomi = { isModuleDisabled: () => false, canWriteModule: () => true };
  __test.state.activeList = { id: 1, name: 'Wocheneinkauf' };
  __test.state.items = [{ id: 1, is_checked: 1 }, { id: 2, is_checked: 1 }, { id: 3, is_checked: 0 }];
  const items = __test.listToolsItems();
  assert.ok(items[0].group, 'die erste Position ist die Gruppe');
  assert.match(items[0].group, /2/, 'die Gruppe nennt die Zahl');
  assert.deepEqual(items[0].items.map((i) => i.action), ['checked-to-pantry', 'clear-checked']);
  assert.equal(items[0].items[1].danger, true);
  assert.equal(items[1].separator, true);
  // Liste | Stammdaten | Destruktiv: drei weitere Gruppen, durch Trenner geschieden.
  assert.equal(items.filter((i) => i.separator).length, 3);
  const actions = toolActions(items);
  assert.ok(actions.indexOf('send-list') < actions.indexOf('manage-categories'));
  assert.equal(actions.at(-1), 'delete-list');
  global.window.yuvomi = {};
});

test('Werkzeugmenue: ohne abgehakte Artikel gibt es keine Abgehakt-Gruppe', () => {
  resetShoppingState();
  __test.state.activeList = { id: 1, name: 'Wocheneinkauf' };
  __test.state.items = [{ id: 1, is_checked: 0 }];
  const items = __test.listToolsItems();
  assert.equal(items.some((i) => i.group), false);
  assert.equal(items[0].action, 'rename-list');
});

test('Werkzeugmenue: ohne Schreibrecht im Vorrat bleibt nur das Loeschen in der Gruppe', () => {
  resetShoppingState();
  global.window.yuvomi = { isModuleDisabled: (m) => m === 'pantry' };
  __test.state.activeList = { id: 1, name: 'Wocheneinkauf' };
  __test.state.items = [{ id: 1, is_checked: 1 }];
  const items = __test.listToolsItems();
  assert.deepEqual(items[0].items.map((i) => i.action), ['clear-checked']);
  global.window.yuvomi = {};
});

test('updateCheckedActions: ein echter Abhak-Treffer aus dem Ruhezustand oeffnet die Pille', () => {
  resetShoppingState();
  __test.state.items = [{ id: 1, is_checked: 1 }];
  __test.updateCheckedActions(fakeContainer(), { userChecked: true });
  assert.equal(__test.getPillPhaseForTest(), 'visible');
});

test('updateCheckedActions: zurueck auf 0 setzt den Automaten in den Ruhezustand', () => {
  resetShoppingState();
  __test.state.items = [{ id: 1, is_checked: 1 }];
  __test.updateCheckedActions(fakeContainer(), { userChecked: true });
  assert.equal(__test.getPillPhaseForTest(), 'visible');

  __test.state.items = [{ id: 1, is_checked: 0 }];
  __test.updateCheckedActions(fakeContainer());
  assert.equal(__test.getPillPhaseForTest(), 'idle');
});

test('updateCheckedActions: die Frist startet NICHT bei jedem weiteren Treffer neu', async () => {
  resetShoppingState();
  __test.setBulkPillHoldMsForTest(50);

  __test.state.items = [{ id: 1, is_checked: 1 }];
  __test.updateCheckedActions(fakeContainer(), { userChecked: true }); // t=0, Frist bis ~50ms

  await new Promise((r) => setTimeout(r, 30));
  __test.state.items = [{ id: 1, is_checked: 1 }, { id: 2, is_checked: 1 }];
  // Ein zweiter Treffer bei bereits sichtbarer Pille - userChecked waere hier
  // ohnehin wirkungslos, weil die Pille nicht mehr im Ruhezustand ist.
  __test.updateCheckedActions(fakeContainer(), { userChecked: true }); // t=30ms
  assert.equal(__test.getPillPhaseForTest(), 'visible', 'Zahl/Aktionen aktualisiert, Frist unangetastet');

  // Haette der zweite Treffer die Frist verlaengert, stuende die Pille bei
  // t=60ms noch (30ms nach dem zweiten Treffer waeren erst 30/50 verstrichen).
  // Ohne Verlaengerung ist die ORIGINALE Frist (t=50ms ab dem ERSTEN Treffer)
  // laengst abgelaufen.
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(__test.getPillPhaseForTest(), 'suppressed',
    'die Frist muss ab dem ERSTEN Treffer laufen, nicht ab dem letzten');
});

test('updateCheckedActions: derselbe Batch zeigt sich nach dem Ausblenden nicht erneut', async () => {
  resetShoppingState();
  __test.setBulkPillHoldMsForTest(20);

  __test.state.items = [{ id: 1, is_checked: 1 }];
  __test.updateCheckedActions(fakeContainer(), { userChecked: true });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(__test.getPillPhaseForTest(), 'suppressed');

  // Ein weiterer Artikel desselben (noch nicht auf 0 gefallenen) Batches darf
  // die Pille nicht zurueckholen.
  __test.state.items = [{ id: 1, is_checked: 1 }, { id: 2, is_checked: 1 }];
  __test.updateCheckedActions(fakeContainer(), { userChecked: true });
  assert.equal(__test.getPillPhaseForTest(), 'suppressed');

  // Erst der Fall auf 0 und ein NEUER Treffer eroeffnen einen neuen Batch.
  __test.state.items = [{ id: 1, is_checked: 0 }, { id: 2, is_checked: 0 }];
  __test.updateCheckedActions(fakeContainer());
  assert.equal(__test.getPillPhaseForTest(), 'idle');

  __test.state.items = [{ id: 1, is_checked: 1 }, { id: 2, is_checked: 0 }];
  __test.updateCheckedActions(fakeContainer(), { userChecked: true });
  assert.equal(__test.getPillPhaseForTest(), 'visible');
});

test('updateCheckedActions: Hover/Fokus auf der Pille schiebt das Ausblenden auf, bis die Interaktion endet', async () => {
  resetShoppingState();
  __test.setBulkPillHoldMsForTest(20);

  __test.state.items = [{ id: 1, is_checked: 1 }];
  __test.updateCheckedActions(fakeContainer(), { userChecked: true });
  __test.setPillInteractingForTest(true);

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(__test.getPillPhaseForTest(), 'deferred',
    'die Frist ist um, aber die Interaktion haelt die Pille noch offen');

  // Interaktion endet (mouseleave/focusout auf der geteilten Schicht):
  bulkPillLayer.fire('mouseleave');
  assert.equal(__test.getPillPhaseForTest(), 'suppressed');
});

test('das Ende einer Interaktion loescht die geteilte Schicht nicht mehr, wenn die Seite laengst verlassen ist', async () => {
  // Die Hover/Fokus-Listener haengen EINMALIG, app-weit an der Schicht (Pantry
  // und Kontakte zeigen dort ihre eigene Pille). Ohne Eigentums-Pruefung
  // wuerde ein Maus-Verlassen auf einer FREMDEN, gerade sichtbaren Pille sie
  // loeschen, nur weil `pillPhase` hier zufaellig noch 'deferred' vom letzten
  // Einkaufsbesuch war.
  resetShoppingState();
  __test.setBulkPillHoldMsForTest(20);

  const container = fakeContainer();
  __test.state.items = [{ id: 1, is_checked: 1 }];
  __test.updateCheckedActions(container, { userChecked: true });
  __test.setPillInteractingForTest(true);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(__test.getPillPhaseForTest(), 'deferred');

  // Seite verlassen, BEVOR die Interaktion endet.
  container.isConnected = false;
  const callsBefore = bulkPillLayer.replaceChildrenCalls;

  bulkPillLayer.fire('mouseleave');
  assert.equal(__test.getPillPhaseForTest(), 'suppressed', 'der interne Zustand darf trotzdem aufraeumen');
  assert.equal(bulkPillLayer.replaceChildrenCalls, callsBefore,
    'eine verlassene Seite darf die geteilte Schicht (moeglicherweise mit einer fremden Pille) nicht anfassen');
});

test('updateCheckedActions: eine veraltete Frist nach einem Listenwechsel bleibt folgenlos', async () => {
  resetShoppingState();
  __test.setBulkPillHoldMsForTest(20);

  __test.state.items = [{ id: 1, is_checked: 1 }];
  __test.updateCheckedActions(fakeContainer(), { userChecked: true });
  assert.equal(__test.getPillPhaseForTest(), 'visible');

  // Ein Listenwechsel (resetPillMachine) waehrend die Frist noch laeuft.
  __test.resetPillMachine();
  assert.equal(__test.getPillPhaseForTest(), 'idle');

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(__test.getPillPhaseForTest(), 'idle',
    'die alte Frist darf den frischen Ruhezustand der neuen Liste nicht ueberschreiben');
});

test('updateCheckedActions: eine veraltete Frist nach dem Verlassen der Seite bleibt folgenlos (isConnected)', async () => {
  resetShoppingState();
  __test.setBulkPillHoldMsForTest(20);

  const container = fakeContainer();
  __test.state.items = [{ id: 1, is_checked: 1 }];
  __test.updateCheckedActions(container, { userChecked: true });
  assert.equal(__test.getPillPhaseForTest(), 'visible');

  // Die Seite wurde verlassen: der Router ersetzt den Inhalt, diese Wurzel
  // haengt nicht mehr im Dokument.
  container.isConnected = false;

  await new Promise((r) => setTimeout(r, 40));
  assert.equal(__test.getPillPhaseForTest(), 'visible',
    'eine Frist ohne lebende Wurzel darf weder den Zustand noch die geteilte Schicht anfassen');
});

// --------------------------------------------------------
// Laden-Verwaltung (#1003)
// --------------------------------------------------------

test('der Laden-Manager meldet sich beim Schliessen NICHT vom Aenderungs-Ereignis ab', () => {
  // Gemessen am 08.09.2026 im laufenden Browser: beim Loeschen raeumt
  // `confirmOverModal` das Modal darunter mit ab, und `api.delete` laeuft
  // danach weiter - `category-manager-changed` kommt also erst, wenn das
  // Element schon aus dem Dokument ist (imDom: false in der Sonde). Wer beim
  // Schliessen abmeldet, verpasst genau diese Aenderung: `state.stores` boete
  // danach einen Laden an, den der Server nicht mehr kennt, und das naechste
  // Speichern liefe in dessen 400-Antwort.
  //
  // Als Textprobe und nicht als Verhaltenstest, weil der Ablauf am echten
  // Modal-Stack haengt (Suspend/Resume ueber zwei Overlays) - der Stub dieser
  // Suite bildet ihn nicht ab. Der Nachweis liegt in der Messung, hier steht
  // nur die Sperre gegen den Rueckfall.
  const src = pageSource('shopping');
  const fn = src.match(/function openStoreManager\(container\)[\s\S]*?\n\}/);
  assert.ok(fn, 'openStoreManager nicht gefunden');
  assert.doesNotMatch(fn[0], /removeEventListener\(\s*'category-manager-changed'/,
    'openStoreManager meldet sich wieder ab und verpasst damit das Loeschen');
  // Die Auffrischung muss im Ereignis stehen, nicht in onClose: onClose laeuft,
  // bevor der Server ueberhaupt geantwortet hat.
  assert.match(fn[0], /const onChanged = async \(\) => \{[\s\S]*?loadStores\(\)/,
    'die Auffrischung gehoert in den Ereignis-Handler');
});

// --------------------------------------------------------
// Mengenangabe -> Vorrats-Uebertrag (#1003, Nachzug zur Preis-Umschrift)
// --------------------------------------------------------

/**
 * Fuehrt `fn` unter einer anderen Format-Locale aus. Die Locale ist im Browser
 * eine Haushalts-Einstellung; der Loader dieser Suite liest sie aus
 * `globalThis.__formatLocale` (Standard 'de'), damit hier genau die Faelle
 * messbar sind, an denen die alte Umschrift still falsch lag.
 */
function withFormatLocale(locale, fn) {
  const vorher = globalThis.__formatLocale;
  globalThis.__formatLocale = locale;
  try { fn(); } finally { globalThis.__formatLocale = vorher; }
}

test('parseShoppingQuantity: die Schreibweisen aus dem Seed bleiben, wie sie waren', () => {
  // Gegen echte Werte aus scripts/seed-demo.js gemessen, nicht gegen erfundene:
  // die Freitext-Menge ist meistens gar keine reine Zahl, und ein Test nur auf
  // "250 g" haette die Rueckfaelle darunter nicht bemerkt.
  const p = __test.parseShoppingQuantity;
  assert.deepEqual(p('250 g'), { quantity: 250, unit: 'g' });
  assert.deepEqual(p('1 kg'), { quantity: 1, unit: 'kg' });
  assert.deepEqual(p('2 l'), { quantity: 2, unit: 'l' });
  assert.deepEqual(p('12'), { quantity: 12, unit: 'pcs' });
  // '1 Laib' faengt mit 'l' an: die Einheit braucht die Wortgrenze, sonst waere
  // ein Laib Brot ein Liter.
  assert.deepEqual(p('1 Laib'), { quantity: 1, unit: 'pcs' });
  assert.deepEqual(p('1 Kopf'), { quantity: 1, unit: 'pcs' });
  assert.deepEqual(p('6 × 1 l'), { quantity: 6, unit: 'pcs' });
  assert.deepEqual(p('4er-Pack'), { quantity: 4, unit: 'pcs' });
  assert.deepEqual(p(''), { quantity: 1, unit: 'pcs' });
  assert.deepEqual(p(null), { quantity: 1, unit: 'pcs' });
});

// R23 (D3): „2 Dosen" und „1 Packung" landeten bei Stück und legten im Vorrat
// eine zweite Zeile neben die Dosen im Regal. Gelesen werden die Einheitennamen
// der Sprache (dieselben Keys, die der Vorrat zeigt) und englische Kurzformen.
test('parseShoppingQuantity: Tube, Rolle, Karton und Portion als englische Kurzform (#2607)', () => {
  const p = __test.parseShoppingQuantity;
  const words = __test.pantryUnitWords(['tube', 'roll', 'box', 'portion']);
  assert.deepEqual(p('2 rolls', words), { quantity: 2, unit: 'roll' });
  assert.deepEqual(p('1 tube', words), { quantity: 1, unit: 'tube' });
  assert.deepEqual(p('3 boxes', words), { quantity: 3, unit: 'box' });
  assert.deepEqual(p('4 portions', words), { quantity: 4, unit: 'portion' });
});

// Codex zu #3306: ja.json hatte fuer box "筱" (Bambus) statt "箱"; "2 箱" fiel
// bei der Uebernahme auf Stueck zurueck. Gelesen wird mit den Locale-Werten,
// aus denen pantryUnitWords() die Woerter holt.
test('parseShoppingQuantity: die japanischen Namen der vier Einheiten (#2607)', () => {
  const p = __test.parseShoppingQuantity;
  const units = JSON.parse(readFileSync(new URL('../public/locales/ja.json', import.meta.url), 'utf8')).pantry.units;
  const ja = new Map(Object.entries(units)
    .filter(([key]) => ['tube', 'roll', 'box', 'portion'].includes(key.split('_')[0]))
    .map(([key, word]) => [word, key.split('_')[0]]));
  assert.deepEqual(p('2 箱', ja), { quantity: 2, unit: 'box' });
  assert.deepEqual(p('1 チューブ', ja), { quantity: 1, unit: 'tube' });
  assert.deepEqual(p('3 ロール', ja), { quantity: 3, unit: 'roll' });
  assert.deepEqual(p('2 人前', ja), { quantity: 2, unit: 'portion' });
});

test('parseShoppingQuantity: Einheiten als Wort, mit und ohne Leerzeichen (R23, D3)', () => {
  const p = __test.parseShoppingQuantity;
  const de = new Map([['dose', 'can'], ['dosen', 'can'], ['packung', 'pkg'], ['packungen', 'pkg'], ['stück', 'pcs'], ['flaschen', 'bottle'], ['g', 'g'], ['l', 'l']]);
  assert.deepEqual(p('2 Dosen', de), { quantity: 2, unit: 'can' });
  assert.deepEqual(p('1 Packung', de), { quantity: 1, unit: 'pkg' });
  assert.deepEqual(p('3 Flaschen', de), { quantity: 3, unit: 'bottle' });
  assert.deepEqual(p('500g', de), { quantity: 500, unit: 'g' });
  assert.deepEqual(p('2 x 500 g', de), { quantity: 2, unit: 'pcs' }, 'das x ist keine Einheit, die 2 ist die Menge');
  assert.deepEqual(p('1 Laib', de), { quantity: 1, unit: 'pcs' }, 'ein unbekanntes Wort bleibt Stück');
  assert.deepEqual(p('1 Liter', de), { quantity: 1, unit: 'pcs' }, 'kein Raten ueber die bekannten Woerter hinaus');

  const words = __test.pantryUnitWords(['pkg', 'can', 'g']);
  assert.equal(words.get('pack'), 'pkg', 'englische Kurzformen gelten in jeder Sprache');
  assert.equal(words.get('pkg'), 'pkg', 'der Schluessel selbst gilt');
  assert.equal(words.get('cans'), 'can');
  assert.equal(words.get('g'), 'g');
  assert.deepEqual(p('2 cans', words), { quantity: 2, unit: 'can' });
});

// R23 (D3): EIN Ort fuer den ganzen Einkauf legte die Milch in den
// Vorratsschrank. Je Zeile vorbelegt: Bestand, sonst Kategorie, sonst Kopf.
test('pantryTransferPreset: Bestand vor Kategorie vor Kopfauswahl (R23, D3)', () => {
  const pre = __test.pantryTransferPreset;
  const words = new Map([['g', 'g'], ['l', 'l']]);
  const pantry = {
    items: [
      { name: 'Milch', unit: 'l', location_id: 2, category: 'Milchprodukte' },
      { name: 'Joghurt', unit: 'pcs', location_id: 2, category: 'Milchprodukte' },
      { name: 'Quark', unit: 'pcs', location_id: 2, category: 'Milchprodukte' },
      { name: 'Sahne', unit: 'pcs', location_id: 3, category: 'Milchprodukte' },
      { name: 'Reis', unit: 'kg', location_id: 1, category: 'Grundnahrung' },
    ],
  };
  assert.deepEqual(pre({ name: ' MILCH ', quantity: '', category: 'Sonstiges' }, pantry, words, '1'),
    { quantity: 1, unit: 'l', locationId: '2', source: 'stock' }, 'gleichnamiger Bestand: sein Ort und seine Einheit');
  assert.deepEqual(pre({ name: 'Reis', quantity: '500 g', category: 'Grundnahrung' }, pantry, words, '1'),
    { quantity: 500, unit: 'g', locationId: '1', source: 'stock' }, 'eine genannte Einheit bleibt - der Server rechnet g in kg');
  assert.deepEqual(pre({ name: 'Butter', quantity: '', category: 'Milchprodukte' }, pantry, words, '1'),
    { quantity: 1, unit: 'pcs', locationId: '2', source: 'category' }, 'der Ort, an dem die Kategorie meistens liegt');
  assert.deepEqual(pre({ name: 'Batterien', quantity: '4', category: 'Haushalt' }, pantry, words, '1'),
    { quantity: 4, unit: 'pcs', locationId: '1', source: 'default' }, 'sonst die Kopfauswahl');
});

test('parseShoppingQuantity: der Dezimaltrenner kommt aus der Region, nicht aus dem Quelltext', () => {
  // In de trennt das Komma. Das konnte die alte Fassung auch - sie hatte den
  // Trenner nur fest verdrahtet und lag damit ueberall sonst falsch.
  withFormatLocale('de', () => {
    assert.deepEqual(__test.parseShoppingQuantity('1,5 kg'), { quantity: 1.5, unit: 'kg' });
  });
  // In en-US und de-CH trennt der Punkt.
  withFormatLocale('en-US', () => {
    assert.deepEqual(__test.parseShoppingQuantity('1.5 kg'), { quantity: 1.5, unit: 'kg' });
  });
  withFormatLocale('de-CH', () => {
    assert.deepEqual(__test.parseShoppingQuantity('0.5 l'), { quantity: 0.5, unit: 'l' });
  });
});

test('parseShoppingQuantity: eine gruppierte Menge wird abgewiesen, nicht geraten', () => {
  // Der Kern des Fehlers: das Gruppierungszeichen ist regionsabhaengig, und
  // beide Deutungen sind vertretbar. "1,000 g" heisst in en-US tausend Gramm,
  // als Dezimalzahl aber ein Gramm - die falsche liegt um den Faktor 1000
  // daneben, und die alte Fassung nahm sie stillschweigend (Menge 1, Einheit g).
  //
  // Abgewiesen wird auf den Standard, nicht auf "1 g": ein Wert mit Einheit
  // sieht nach einer verstandenen Angabe aus. "1 Stueck" sagt sichtbar, dass
  // nichts erkannt wurde, und der Uebernahme-Dialog zeigt beides in einem Feld,
  // das sich korrigieren laesst.
  withFormatLocale('en-US', () => {
    assert.deepEqual(__test.parseShoppingQuantity('1,000 g'), { quantity: 1, unit: 'pcs' });
  });
  withFormatLocale('de', () => {
    assert.deepEqual(__test.parseShoppingQuantity('1.000 g'), { quantity: 1, unit: 'pcs' });
  });
  // Zwei Stellen hinter dem Trenner sind nicht mehrdeutig und bleiben Dezimalangabe.
  withFormatLocale('en-US', () => {
    assert.deepEqual(__test.parseShoppingQuantity('1.25 kg'), { quantity: 1.25, unit: 'kg' });
  });
});

test('parseShoppingQuantity: oestliche Ziffern kommen ueberhaupt an', () => {
  // `\d` ist in JavaScript ASCII. Unter fa oder ar-EG zeigt die Oberflaeche
  // ihre eigenen Ziffern, und wer sie eintippt, traf die alte Regex nicht -
  // die Menge fiel wortlos auf 1 Stueck zurueck, egal was dastand.
  withFormatLocale('fa', () => {
    assert.deepEqual(__test.parseShoppingQuantity('۲۵۰ g'), { quantity: 250, unit: 'g' });
    assert.deepEqual(__test.parseShoppingQuantity('۱٫۵ kg'), { quantity: 1.5, unit: 'kg' });
    // Das Einheitenwort bleibt bewusst unuebersetzt (siehe Kopf der Funktion):
    // erkannt wird die ZAHL, das Wort landet bei 'Stueck'.
    assert.deepEqual(__test.parseShoppingQuantity('۲۵۰ گرم'), { quantity: 250, unit: 'pcs' });
  });
  withFormatLocale('ar-EG', () => {
    assert.deepEqual(__test.parseShoppingQuantity('٢٥٠ g'), { quantity: 250, unit: 'g' });
    // Auch hier gilt die Gruppierung der Region (٬), nicht die von en-US. Die
    // fuehrende Ziffer ist bewusst NICHT die 1: mit „١٬٠٠٠ g" war dieser Test
    // gruen, obwohl die Umschrift die Gruppierung gar nicht erkannte - der
    // abgeschnittene Anfang „1" traf zufaellig denselben Wert wie der Standard.
    // Ein Guard, dessen Erwartung auf zwei Wegen erreichbar ist, misst nichts.
    assert.deepEqual(__test.parseShoppingQuantity('٢٬٠٠٠ g'), { quantity: 1, unit: 'pcs' });
  });
});

test('parseShoppingQuantity: eine mitten im Trenner abgeschnittene Menge wird abgewiesen', () => {
  // Die Gruppierungspruefung greift am MUSTER: drei Ziffern hinter dem Trenner.
  // „٢٬٥٠" hat zwei, ist also keine erkannte Gruppierung - und ein Zeichen, das
  // die Region ueberhaupt nicht als Trenner kennt, steht sowieso einfach da.
  // Diese Regex liest nur den ANFANG und naehme daraus wortlos die 2.
  withFormatLocale('ar-EG', () => {
    assert.deepEqual(__test.parseShoppingQuantity('٢٬٥٠ g'), { quantity: 1, unit: 'pcs' });
  });
  // Unter fa trennt das ASCII-Komma nichts.
  withFormatLocale('fa', () => {
    assert.deepEqual(__test.parseShoppingQuantity('1,5 kg'), { quantity: 1, unit: 'pcs' });
  });
  // Der Schweizer Gruppierungsapostroph, den weder de noch en-US kennt.
  withFormatLocale('de', () => {
    assert.deepEqual(__test.parseShoppingQuantity("1'000 g"), { quantity: 1, unit: 'pcs' });
  });
  // Ein Leerzeichen trennt dagegen zwei Angaben und schneidet nichts ab.
  withFormatLocale('de', () => {
    assert.deepEqual(__test.parseShoppingQuantity('6 × 1 l'), { quantity: 6, unit: 'pcs' });
  });
  // Und ein `x` ist kein Trenner: nach ihm ist die Zahl vollstaendig gelesen. Die
  // Pruefung war erst „irgendein Zeichen zwischen zwei Ziffern" und traf damit
  // die Multiplikator-Schreibweise mit, die der Kommentar an der Regex
  // ausdruecklich lesbar halten will.
  withFormatLocale('de', () => {
    assert.deepEqual(__test.parseShoppingQuantity('2x500 g'), { quantity: 2, unit: 'pcs' });
    assert.deepEqual(__test.parseShoppingQuantity('3x'), { quantity: 3, unit: 'pcs' });
    assert.deepEqual(__test.parseShoppingQuantity('4er-Pack'), { quantity: 4, unit: 'pcs' });
    // Die kompakte Form auch mit dem typografischen Kreuz.
    assert.deepEqual(__test.parseShoppingQuantity('2×500 ml'), { quantity: 2, unit: 'pcs' });
  });
});

test('parseShoppingQuantity: eine Gruppierung im REST laesst die fuehrende Menge stehen', () => {
  // „6 × 1.000 ml" ist eine ganz gewoehnliche Einkaufszeile: sechs Flaschen zu
  // je einem Liter. Gelesen wird nur die 6, die 1.000 wird gar nicht angefasst -
  // sie darf die Zeile deshalb auch nicht abweisen. Vorher fiel sie auf 1 Stueck.
  withFormatLocale('de', () => {
    assert.deepEqual(__test.parseShoppingQuantity('6 × 1.000 ml'), { quantity: 6, unit: 'pcs' });
  });
  withFormatLocale('en-US', () => {
    assert.deepEqual(__test.parseShoppingQuantity('6 × 1,000 ml'), { quantity: 6, unit: 'pcs' });
  });
  withFormatLocale('ar-EG', () => {
    assert.deepEqual(__test.parseShoppingQuantity('٦ × ١٬٠٠٠ ml'), { quantity: 6, unit: 'pcs' });
  });
  // Im fuehrenden Token wird weiter abgewiesen - die Eingrenzung ist kein Freibrief.
  withFormatLocale('de', () => {
    assert.deepEqual(__test.parseShoppingQuantity('1.000 g'), { quantity: 1, unit: 'pcs' });
  });
});

test('parseShoppingQuantity: der Trenner der Region bleibt der Trenner, auch nach der Gruppierungspruefung', () => {
  // Gegenprobe zur REIHENFOLGE in toDecimalString. Wuerde die Gruppierung erst
  // nach dem Ersetzen des Dezimaltrenners geprueft, waere „1,000" in de schon ein
  // „1.000" - und der Punkt IST dort das Gruppierungszeichen. Eine gueltige
  // Menge von einem Gramm floege dann als vermeintlich gruppiert raus.
  withFormatLocale('de', () => {
    assert.deepEqual(__test.parseShoppingQuantity('1,000 g'), { quantity: 1, unit: 'g' });
  });
  withFormatLocale('en-US', () => {
    assert.deepEqual(__test.parseShoppingQuantity('1.000 g'), { quantity: 1, unit: 'g' });
  });
});

// --------------------------------------------------------
// Abhaken gegen eine ueberholende Auffrischung
//
// WARUM ALS REIHENFOLGE-TEST: der Fehler ist nicht „es fehlt eine Wache",
// sondern „die Antwort trifft NACH der Bearbeitung ein". Eine Textprobe auf das
// Vorhandensein von `pendingChecks` bliebe gruen, auch wenn der Merker zum
// falschen Zeitpunkt geraeumt wird - und genau daran ist die erste Fassung
// dieses Fixes gescheitert (Loeschen beim PATCH-Erfolg kam zu frueh). Die Tests
// unten stellen die Reihenfolge deshalb wirklich: der GET wird von Hand
// aufgeloest, nachdem der PATCH durch ist.
// --------------------------------------------------------

/** Container ohne DOM: alle Render-Helfer steigen an ihrem Null-Guard aus. */
function makeNullContainer() {
  return { querySelector: () => null, querySelectorAll: () => [] };
}

/** Ein von Hand aufloesbares Versprechen - damit steht die Reihenfolge fest. */
function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

function milk(isChecked) {
  return { id: 10, name: 'Milch', is_checked: isChecked, category: 'Sonstiges', sort_order: 0 };
}

test('Abhaken ueberlebt eine Auffrischung, deren GET aelter ist als der PATCH', async () => {
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [{ id: 1, name: 'Einkauf', item_total: 1, item_checked: 0 }];
  __test.state.items = [milk(0)];

  const gate = deferred();
  globalThis.__apiStub = {
    // Der Schnappschuss dieser Auffrischung ist VOR dem Abhaken entstanden.
    get: () => gate.promise,
    patch: async () => ({ data: null }),
  };

  // 1. Eine Auffrischung geht los (Kategorie-Manager, Ladenverwaltung, Import).
  const loading = __test.loadItems(1);
  // 2. Die Liste ist bedienbar: der Nutzer hakt ab, der PATCH ist durch.
  await __test.toggleShoppingItem(10, 0, makeNullContainer());
  assert.equal(__test.checkedOf(__test.state.items[0]), 1, 'optimistisch abgehakt');
  // 3. ERST JETZT trifft die alte Antwort ein.
  gate.resolve({ data: [milk(0)] });
  await loading;

  assert.equal(__test.checkedOf(__test.state.items[0]), 1,
    'die alte Antwort darf die Bearbeitung nicht zurueckdrehen');
  delete globalThis.__apiStub;
});

test('die Haptik kommt im Moment des Tipps, nicht erst mit der Serverantwort (R16)', async () => {
  // Die Zeile wechselt sofort (optimistisch), das Vibrieren kam erst nach dem
  // PATCH - auf einer langsamen Leitung im Laden also spuerbar nach dem Bild.
  // Zwei Rueckmeldungen fuer EINEN Tipp gehoeren in denselben Moment.
  resetShoppingState();
  __test.state.lists = [{ id: 1, name: 'Einkauf', item_total: 1, item_checked: 0 }];
  __test.state.items = [milk(0)];
  const pulses = [];
  globalThis.__vibrateStub = (pattern) => pulses.push(pattern);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  globalThis.__apiStub = { patch: () => gate.then(() => ({ data: null })) };
  const pending = __test.toggleShoppingItem(10, 0, makeNullContainer());
  assert.deepEqual(pulses, [10], 'vibriert, waehrend der PATCH noch laeuft');
  release();
  await pending;
  assert.deepEqual(pulses, [10], 'genau einmal - die Antwort vibriert nicht noch einmal');
  delete globalThis.__apiStub;
  delete globalThis.__vibrateStub;
});

test('ein spaeter begonnenes Laden raeumt den Merker - fremde Aenderungen kommen durch', async () => {
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [{ id: 1, name: 'Einkauf', item_total: 1, item_checked: 0 }];
  __test.state.items = [milk(0)];

  globalThis.__apiStub = { get: async () => ({ data: [milk(0)] }), patch: async () => ({ data: null }) };
  await __test.toggleShoppingItem(10, 0, makeNullContainer());
  assert.equal(__test.checkedOf(__test.state.items[0]), 1);

  // Dieses Laden beginnt NACH der Bestaetigung: sein Schnappschuss kennt den
  // Wert, seine Antwort ist die frischere Wahrheit. Haelt der Merker hier noch,
  // koennte niemand im Haushalt den Artikel je wieder zurueckholen.
  await __test.loadItems(1);
  assert.equal(__test.checkedOf(__test.state.items[0]), 0,
    'ein Merker, der nie geraeumt wird, macht den Server unwirksam');
  assert.equal(__test.intents.size, 0, 'kein Rest im Merker');
  delete globalThis.__apiStub;
});

test('scheitert der PATCH, bleibt kein Merker stehen', async () => {
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [{ id: 1, name: 'Einkauf', item_total: 1, item_checked: 0 }];
  __test.state.items = [milk(0)];

  const toasts = [];
  global.window.yuvomi.showToast = (msg, tone) => toasts.push([msg, tone]);
  globalThis.__apiStub = {
    get: async () => ({ data: [milk(0)] }),
    patch: async () => { throw Object.assign(new Error('nope'), { data: { error: 'kaputt' } }); },
  };

  await __test.toggleShoppingItem(10, 0, makeNullContainer());
  assert.equal(__test.checkedOf(__test.state.items[0]), 0, 'zurueckgedreht');
  assert.equal(__test.intents.size, 0, 'ein gescheiterter Wunsch darf nichts auftragen');
  // ZURUECKGEROLLT NENNT ARTIKEL, STAND UND NAECHSTEN SCHRITT (Critique R21,
  // D15): bis hier stand "Ein Fehler ist aufgetreten." - weder welcher Artikel
  // noch dass er wieder offen ist. Der Text des Servers kommt nie an.
  assert.deepEqual(toasts, [[`common.errorCheckRolledBack${JSON.stringify({ name: __test.state.items[0].name })}`, 'danger']]);

  // Und die naechste Auffrischung traegt nichts nach.
  await __test.loadItems(1);
  assert.equal(__test.checkedOf(__test.state.items[0]), 0);
  delete globalThis.__apiStub;
  delete global.window.yuvomi.showToast;
});

test('eine aeltere Antwort, die NACH einer juengeren landet, fasst den Stand nicht mehr an', async () => {
  // Der Fall, den `settledAt` allein nicht deckt (Codex-Befund P1 zu PR #1072):
  // die juengere Antwort raeumt den Merker zu Recht - sie kennt den Wert -, und
  // die aeltere schrieb danach den Stand von vor der Bearbeitung zurueck.
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [{ id: 1, name: 'Einkauf', item_total: 1, item_checked: 0 }];
  __test.state.items = [milk(0)];

  const alt = deferred();   // Schnappschuss VOR dem Abhaken
  const neu = deferred();   // Schnappschuss NACH der Bestaetigung
  const gates = [alt, neu];
  globalThis.__apiStub = { get: () => gates.shift().promise, patch: async () => ({ data: null }) };

  const ladenAlt = __test.loadItems(1);            // beginnt zuerst
  await __test.toggleShoppingItem(10, 0, makeNullContainer());
  const ladenNeu = __test.loadItems(1);            // beginnt danach

  // Die JUENGERE landet zuerst und raeumt den Merker.
  neu.resolve({ data: [milk(1)] });
  await ladenNeu;
  assert.equal(__test.checkedOf(__test.state.items[0]), 1);
  assert.equal(__test.intents.size, 0, 'die juengere Antwort kennt den Wert, der Merker darf gehen');

  // Und jetzt trifft die AELTERE ein.
  alt.resolve({ data: [milk(0)] });
  await ladenAlt;
  assert.equal(__test.checkedOf(__test.state.items[0]), 1,
    'eine ueberholte Antwort darf den bereits angewandten Stand nicht mehr ueberschreiben');
  delete globalThis.__apiStub;
});

test('scheitert der PATCH, springt die Zeile auf den FRISCHEN Serverstand zurueck', async () => {
  // Ohne diesen Weg naehme der Ruecksprung den Wert von vor dem Antippen - eine
  // Angabe, die der Server nie hatte, wenn jemand anderes die Zeile inzwischen
  // umgestellt hat. Die Auffrischung ist die letzte Stelle, die davon weiss.
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [{ id: 1, name: 'Einkauf', item_total: 1, item_checked: 0 }];
  __test.state.items = [milk(0)];

  const toasts = [];
  global.window.yuvomi.showToast = (msg) => toasts.push(msg);
  const patchGate = deferred();
  globalThis.__apiStub = {
    // Jemand anderes im Haushalt hat den Artikel ebenfalls abgehakt.
    get: async () => ({ data: [milk(1)] }),
    patch: () => patchGate.promise,
  };

  const abhaken = __test.toggleShoppingItem(10, 0, makeNullContainer());
  await __test.loadItems(1);
  assert.equal(__test.checkedOf(__test.state.items[0]), 1);

  patchGate.promise.catch(() => {});
  patchGate.resolve(Promise.reject(Object.assign(new Error('nope'), { data: { error: 'kaputt' } })));
  await abhaken;

  assert.equal(__test.checkedOf(__test.state.items[0]), 1,
    'der Ruecksprung muss den frischen Serverstand treffen, nicht den Stand von vor dem Antippen');
  assert.equal(__test.state.lists[0].item_checked, 1, 'und der Zaehler muss dazu passen');
  assert.equal(toasts.length, 1);
  delete globalThis.__apiStub;
  delete global.window.yuvomi.showToast;
});

// --------------------------------------------------------
// Eine Antwort aus dem Offline-Cache ist kein Beweis
//
// `/shopping` steht in `API_CACHE_WHITELIST` (sw.js). Faellt das Netz aus,
// liefert `networkFirstApi` die zuletzt gecachte Antwort mit ihrem
// urspruenglichen Status 200 - vom Aufrufer sonst nicht von einer frischen zu
// unterscheiden, und eine Mutation leert diesen Cache nicht. Genau der Fall im
// Laden bei wackligem Netz (Codex-Befund P1 zu PR #1072).
// --------------------------------------------------------

test('eine gecachte Antwort raeumt den Merker NICHT', async () => {
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [{ id: 1, name: 'Einkauf', item_total: 1, item_checked: 0 }];
  __test.state.items = [milk(0)];

  globalThis.__apiStub = {
    // Der Cache-Stand ist von VOR dem Abhaken - und traegt trotzdem 200.
    getWithSource: async () => ({ data: { data: [milk(0)] }, fromCache: true }),
    patch: async () => ({ data: null }),
  };

  await __test.toggleShoppingItem(10, 0, makeNullContainer());
  assert.equal(__test.checkedOf(__test.state.items[0]), 1);

  // Ein spaeter begonnenes Laden - aber offline. Es beweist nichts.
  await __test.loadItems(1);
  assert.equal(__test.checkedOf(__test.state.items[0]), 1,
    'offline darf die Zeile nicht auf den Cache-Stand zurueckspringen');
  assert.equal(__test.intents.size, 1, 'der Merker muss stehen bleiben');

  // Sobald das Netz wieder da ist, raeumt eine echte Antwort auf.
  globalThis.__apiStub.getWithSource = async () => ({ data: { data: [milk(1)] }, fromCache: false });
  await __test.loadItems(1);
  assert.equal(__test.intents.size, 0, 'die netzfrische Antwort raeumt');
  delete globalThis.__apiStub;
});

test('eine gecachte Antwort setzt die Ruecksprung-Grundlage nicht neu', async () => {
  // Sonst haette der Cache-Stand das letzte Wort darueber, was „der Server
  // zuletzt sagte" - und er ist beliebig alt.
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [{ id: 1, name: 'Einkauf', item_total: 1, item_checked: 0 }];
  __test.state.items = [milk(0)];

  global.window.yuvomi.showToast = () => {};
  const patchGate = deferred();
  globalThis.__apiStub = {
    // Erst frisch: jemand anderes hat den Artikel ebenfalls abgehakt.
    getWithSource: async () => ({ data: { data: [milk(1)] }, fromCache: false }),
    patch: () => patchGate.promise,
  };

  const abhaken = __test.toggleShoppingItem(10, 0, makeNullContainer());
  await __test.loadItems(1);

  // Dann faellt das Netz aus, und der Cache traegt noch den Stand von vorher.
  globalThis.__apiStub.getWithSource = async () => ({ data: { data: [milk(0)] }, fromCache: true });
  await __test.loadItems(1);

  patchGate.promise.catch(() => {});
  patchGate.resolve(Promise.reject(Object.assign(new Error('nope'), { data: { error: 'kaputt' } })));
  await abhaken;

  assert.equal(__test.checkedOf(__test.state.items[0]), 1,
    'die Grundlage bleibt die frische 1, nicht die gecachte 0');
  delete globalThis.__apiStub;
  delete global.window.yuvomi.showToast;
});

test('eine gecachte Antwort verdraengt keine echte, die spaeter eintrifft', async () => {
  // Bei wackligem Netz scheitert die SPAETER begonnene Anfrage oft zuerst und
  // wird aus dem Cache bedient. Zoege sie die Wasserstandsmarke hoch, waere die
  // frueher begonnene, aber ECHTE Antwort danach „veraltet" - der Cache haette
  // den frischen Stand verdraengt (Codex-Befund P2 zu PR #1072).
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [{ id: 1, name: 'Einkauf', item_total: 1, item_checked: 0 }];
  __test.state.items = [milk(0)];

  const frisch = deferred();
  const antworten = [
    () => frisch.promise,                                             // beginnt zuerst, antwortet spaet
    async () => ({ data: { data: [milk(0)] }, fromCache: true }),     // beginnt spaeter, aus dem Cache
  ];
  globalThis.__apiStub = { getWithSource: () => antworten.shift()(), patch: async () => ({ data: null }) };

  const ladenFrisch = __test.loadItems(1);   // startedAt 1
  await __test.loadItems(1);                 // startedAt 2, aus dem Cache

  frisch.resolve({ data: { data: [milk(1)] }, fromCache: false });
  await ladenFrisch;

  assert.equal(__test.checkedOf(__test.state.items[0]), 1,
    'die echte Antwort muss ankommen, auch wenn eine gecachte spaeter begann');
  delete globalThis.__apiStub;
});

test('ein zweites Antippen springt nicht am ersten, erfolgreichen vorbei zurueck', async () => {
  // Auffrischung startet bei is_checked 0, das erste Antippen (0->1) wird
  // BESTAETIGT, das zweite (1->0) laeuft noch, dann trifft die alte Antwort
  // ein. Setzte sie die Ruecksprung-Grundlage auf ihre 0, landete ein
  // Fehlschlag des zweiten Antippens bei 0 - obwohl der Server 1 bestaetigt hat.
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [{ id: 1, name: 'Einkauf', item_total: 1, item_checked: 0 }];
  __test.state.items = [milk(0)];

  global.window.yuvomi.showToast = () => {};
  const alt = deferred();
  let patchZaehler = 0;
  globalThis.__apiStub = {
    getWithSource: () => alt.promise,
    patch: async () => {
      patchZaehler += 1;
      if (patchZaehler === 1) return { data: null };                  // erstes Antippen: Erfolg
      throw Object.assign(new Error('nope'), { data: { error: 'kaputt' } });
    },
  };

  const laden = __test.loadItems(1);                                   // Schnappschuss: 0
  await __test.toggleShoppingItem(10, 0, makeNullContainer());         // 0 -> 1, bestaetigt
  assert.equal(__test.checkedOf(__test.state.items[0]), 1);

  const zweites = __test.toggleShoppingItem(10, 1, makeNullContainer()); // 1 -> 0, ausstehend
  alt.resolve({ data: { data: [milk(0)] }, fromCache: false });
  await laden;
  await zweites;

  assert.equal(__test.checkedOf(__test.state.items[0]), 1,
    'der Ruecksprung gehoert auf die bestaetigte 1, nicht auf die 0 des alten Schnappschusses');
  delete globalThis.__apiStub;
  delete global.window.yuvomi.showToast;
});

// --------------------------------------------------------
// Die Liste gehoert zur Aktion (Codex-Befunde P1/P2 zu PR #1072, vierte Runde)
// --------------------------------------------------------

test('eine Auffrischung von Liste B raeumt den Merker von Liste A nicht', async () => {
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [
    { id: 1, name: 'A', item_total: 1, item_checked: 0 },
    { id: 2, name: 'B', item_total: 0, item_checked: 0 },
  ];
  __test.state.activeListId = 1;
  __test.state.items = [milk(0)];

  globalThis.__apiStub = {
    getWithSource: async () => ({ data: { data: [] }, fromCache: false }),
    patch: async () => ({ data: null }),
  };

  await __test.toggleShoppingItem(10, 0, makeNullContainer());
  assert.equal(__test.intents.size, 1);

  // Zu B wechseln und dort auffrischen. Die Antwort sagt ueber A nichts aus.
  __test.state.activeListId = 2;
  await __test.loadItems(2);
  assert.equal(__test.intents.size, 1,
    'der Merker von Liste A gehoert nicht Liste B');

  // Zurueck zu A, und diesmal offline: ohne den Merker kaeme der Cache-Stand.
  __test.state.activeListId = 1;
  globalThis.__apiStub.getWithSource = async () => ({ data: { data: [milk(0)] }, fromCache: true });
  await __test.loadItems(1);
  assert.equal(__test.checkedOf(__test.state.items[0]), 1,
    'der abgehakte Artikel muss den Umweg ueber B ueberstehen');
  delete globalThis.__apiStub;
});

test('die Wasserstandsmarke gilt je Liste, nicht global', async () => {
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [
    { id: 1, name: 'A', item_total: 1, item_checked: 0 },
    { id: 2, name: 'B', item_total: 0, item_checked: 0 },
  ];
  __test.state.activeListId = 1;
  __test.state.items = [];

  const aLauf = deferred();
  const antworten = [
    () => aLauf.promise,                                                 // A, beginnt zuerst
    async () => ({ data: { data: [] }, fromCache: false }),              // B, beginnt danach
  ];
  globalThis.__apiStub = { getWithSource: () => antworten.shift()() };

  const ladenA = __test.loadItems(1);      // startedAt 1, Liste A
  __test.state.activeListId = 2;
  await __test.loadItems(2);               // startedAt 2, Liste B - zieht global die Marke hoch
  __test.state.activeListId = 1;

  aLauf.resolve({ data: { data: [milk(0)] }, fromCache: false });
  await ladenA;

  assert.equal(__test.state.items.length, 1,
    'die brauchbare A-Antwort darf nicht daran scheitern, dass B dazwischen lief');
  delete globalThis.__apiStub;
});

test('zweimal antippen vor dem ersten Rundlauf: der Ruecksprung bleibt der Serverstand', async () => {
  // Beide PATCHes scheitern. Der erste schweigt wegen der Folgenummer, der
  // zweite springt zurueck - und zwar auf 0, nicht auf den optimistischen
  // Zwischenwert 1, den der Server nie hatte.
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [{ id: 1, name: 'Einkauf', item_total: 1, item_checked: 0 }];
  __test.state.items = [milk(0)];

  global.window.yuvomi.showToast = () => {};
  const tore = [deferred(), deferred()];
  let n = 0;
  globalThis.__apiStub = {
    getWithSource: async () => ({ data: { data: [milk(0)] }, fromCache: false }),
    patch: () => tore[n++].promise,
  };

  const erstes  = __test.toggleShoppingItem(10, 0, makeNullContainer());   // 0 -> 1
  const zweites = __test.toggleShoppingItem(10, 1, makeNullContainer());   // 1 -> 0

  for (const tor of tore) {
    tor.promise.catch(() => {});
    tor.resolve(Promise.reject(Object.assign(new Error('nope'), { data: { error: 'kaputt' } })));
  }
  await Promise.all([erstes, zweites]);

  assert.equal(__test.checkedOf(__test.state.items[0]), 0,
    'nach zwei Fehlschlaegen gehoert der Stand von vor dem ERSTEN Antippen in die Zeile');
  assert.equal(__test.state.lists[0].item_checked, 0, 'und der Zaehler dazu');
  delete globalThis.__apiStub;
  delete global.window.yuvomi.showToast;
});

test('ein ueberholter, aber ERFOLGREICHER Rundlauf bleibt die Ruecksprung-Grundlage', async () => {
  // Zweimal antippen, der erste PATCH gelingt, der zweite scheitert. Wird der
  // Erfolg des ersten bloss verworfen, springt die Zeile auf den Stand von vor
  // BEIDEN zurueck - der Server steht dann auf dem Wert des ersten
  // (Codex-Befund P2 zu PR #1072, sechste Runde).
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [{ id: 1, name: 'Einkauf', item_total: 1, item_checked: 0 }];
  __test.state.activeListId = 1;
  __test.state.items = [milk(0)];

  global.window.yuvomi.showToast = () => {};
  const tore = [deferred(), deferred()];
  let n = 0;
  globalThis.__apiStub = {
    getWithSource: async () => ({ data: { data: [milk(0)] }, fromCache: false }),
    patch: () => tore[n++].promise,
  };

  const erstes  = __test.toggleShoppingItem(10, 0, makeNullContainer());   // 0 -> 1
  const zweites = __test.toggleShoppingItem(10, 1, makeNullContainer());   // 1 -> 0

  tore[0].resolve({ data: null });                                          // erster: Erfolg
  await erstes;
  tore[1].promise.catch(() => {});
  tore[1].resolve(Promise.reject(Object.assign(new Error('nope'), { data: { error: 'kaputt' } })));
  await zweites;

  assert.equal(__test.checkedOf(__test.state.items[0]), 1,
    'der Server steht auf dem Wert des ERSTEN Rundlaufs, dorthin gehoert der Ruecksprung');
  assert.equal(__test.state.lists[0].item_checked, 1, 'und der Zaehler dazu');
  delete globalThis.__apiStub;
  delete global.window.yuvomi.showToast;
});

test('ein Fehlschlag nach dem Listenwechsel dreht den Zaehler der URSPRUNGSLISTE zurueck', async () => {
  // `state.items` traegt dann die Zeilen von B, die Zeile aus A ist nicht mehr
  // zu finden. Stand die Zaehler-Buchung im `if (current)`, blieb die
  // optimistische Erhoehung von A stehen - und `loadItems` frischt nur die
  // Artikel auf, die Zaehler kommen aus `loadLists`.
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [
    { id: 1, name: 'A', item_total: 1, item_checked: 0 },
    { id: 2, name: 'B', item_total: 0, item_checked: 0 },
  ];
  __test.state.activeListId = 1;
  __test.state.items = [milk(0)];

  global.window.yuvomi.showToast = () => {};
  const tor = deferred();
  globalThis.__apiStub = {
    getWithSource: async () => ({ data: { data: [] }, fromCache: false }),
    patch: () => tor.promise,
  };

  const abhaken = __test.toggleShoppingItem(10, 0, makeNullContainer());
  assert.equal(__test.state.lists[0].item_checked, 1, 'optimistisch gebucht');

  // Listenwechsel, waehrend der PATCH laeuft.
  __test.state.activeListId = 2;
  __test.state.items = [];

  tor.promise.catch(() => {});
  tor.resolve(Promise.reject(Object.assign(new Error('nope'), { data: { error: 'kaputt' } })));
  await abhaken;

  assert.equal(__test.state.lists[0].item_checked, 0,
    'der Zaehler von Liste A gehoert zurueckgedreht, auch ohne sichtbare Zeile');
  assert.equal(__test.state.lists[1].item_checked, 0, 'und Liste B bleibt unberuehrt');
  delete globalThis.__apiStub;
  delete global.window.yuvomi.showToast;
});

test('ein geloeschter Artikel bucht seinen Zaehler nicht doppelt zurueck', async () => {
  // Abhaken, sofort loeschen, dann scheitert der PATCH. Das Loeschen hat den
  // Zaehler schon korrigiert; ohne Raeumung des Merkers buchte der Fehlschlag
  // ein zweites Mal und hinterliess `item_checked: -1` (Codex-Befund P2 zu
  // PR #1072, siebte Runde - Folge der Zaehlerbuchung aus der sechsten).
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [{ id: 1, name: 'Einkauf', item_total: 1, item_checked: 0 }];
  __test.state.activeListId = 1;
  __test.state.items = [milk(0)];

  global.window.yuvomi.showToast = () => {};
  const tor = deferred();
  globalThis.__apiStub = {
    getWithSource: async () => ({ data: { data: [] }, fromCache: false }),
    patch: () => tor.promise,
    delete: async () => ({ data: null }),
  };

  const abhaken = __test.toggleShoppingItem(10, 0, makeNullContainer());
  assert.equal(__test.state.lists[0].item_checked, 1);

  __test.deleteItemUndoable(10, makeNullContainer());
  assert.equal(__test.state.lists[0].item_total, 0);
  assert.equal(__test.state.lists[0].item_checked, 0, 'das Loeschen hat schon korrigiert');
  // Die Absicht bleibt liegen - sie wird beim Zuruecknehmen gebraucht, damit
  // die wiederhergestellte Zeile zeigt, was der Server inzwischen hat. Was das
  // Loeschen ihr nimmt, ist nur die ZAEHLERQUITTUNG.
  assert.equal(__test.intents.size, 1, 'die Absicht ueberlebt fuer das Zuruecknehmen');
  assert.equal(__test.intents.get(10).delta, 0, 'ihre Buchung ist mit dem Loeschen abgegolten');

  tor.promise.catch(() => {});
  tor.resolve(Promise.reject(Object.assign(new Error('nope'), { data: { error: 'kaputt' } })));
  await abhaken;

  assert.equal(__test.state.lists[0].item_checked, 0,
    'der Fehlschlag darf nicht ein zweites Mal buchen');
  delete globalThis.__apiStub;
  delete global.window.yuvomi.showToast;
});

test('offline zurueck zu Liste A zeigt A, nicht die liegengebliebenen Artikel von B', async () => {
  // A laden, zu B wechseln, offline zurueck zu A. Die gecachte A-Antwort wurde
  // abgelehnt, weil A einmal netzfrisch geladen war - und `switchList` loescht
  // danach den Fehler und zeichnet die noch liegenden Artikel von B unter dem
  // Reiter von A. Ohne Meldung, und jede Aktion traf ab da die falsche Liste
  // (Codex-Befund P1 zu PR #1072, neunte Runde).
  resetShoppingState();
  __test.state.lists = [
    { id: 1, name: 'A', item_total: 1, item_checked: 0 },
    { id: 2, name: 'B', item_total: 1, item_checked: 0 },
  ];
  const aWare = { ...milk(0), id: 10, name: 'Milch' };
  const bWare = { ...milk(0), id: 20, name: 'Brot' };

  const antworten = [
    async () => ({ data: { data: [aWare] }, fromCache: false }),   // A, netzfrisch
    async () => ({ data: { data: [bWare] }, fromCache: false }),   // B, netzfrisch
    async () => ({ data: { data: [aWare] }, fromCache: true }),    // A, offline
  ];
  globalThis.__apiStub = { getWithSource: () => antworten.shift()() };

  __test.state.activeListId = 1; await __test.loadItems(1);
  assert.deepEqual(__test.state.items.map((i) => i.id), [10]);

  __test.state.activeListId = 2; await __test.loadItems(2);
  assert.deepEqual(__test.state.items.map((i) => i.id), [20]);

  __test.state.activeListId = 1; await __test.loadItems(1);
  assert.deepEqual(__test.state.items.map((i) => i.id), [10],
    'die gecachte A-Antwort gehoert angewandt, solange der Bestand einer anderen Liste gehoert');
  delete globalThis.__apiStub;
});

test('nach einem Fehlschlag derselben Liste wird die gecachte Antwort angenommen', async () => {
  // Folge des Zugehoerigkeits-Fixes: `state.items = []` im Fehlerzweig liess
  // `_itemsListId` stehen, und die Cache-Wache lehnte danach die einzige
  // brauchbare Antwort ab - die Liste stand als echt leer da, ohne Meldung
  // (Codex-Befund P2 zu PR #1072, zehnte Runde).
  resetShoppingState();
  __test.state.lists = [{ id: 1, name: 'A', item_total: 1, item_checked: 0 }];

  const antworten = [
    async () => ({ data: { data: [milk(0)] }, fromCache: false }),   // erst netzfrisch
    async () => { throw Object.assign(new Error('500'), { data: { error: 'kaputt' } }); },
    async () => ({ data: { data: [milk(0)] }, fromCache: true }),    // Wiederholung: aus dem Cache
  ];
  globalThis.__apiStub = { getWithSource: () => antworten.shift()() };

  await __test.loadItems(1);
  assert.equal(__test.state.items.length, 1);

  // Derselbe Ablauf wie in `switchList`: Fehler, Bestand verwerfen.
  await __test.loadItems(1).catch(() => { __test.clearItems(); });
  assert.equal(__test.state.items.length, 0);

  await __test.loadItems(1);
  assert.equal(__test.state.items.length, 1,
    'ist der Bestand verworfen, ist die gecachte Antwort das Beste, was es gibt');
  delete globalThis.__apiStub;
});

// --------------------------------------------------------
// Live-Aktualisierung: fremde Aenderungen erreichen den Zettel
// --------------------------------------------------------

const bread = (isChecked = 0) => ({ id: 11, name: 'Brot', is_checked: isChecked, category: 'Backwaren', sort_order: 0 });
const eier  = () => ({ id: 12, name: 'Eier', is_checked: 0, category: 'Sonstiges', sort_order: 0 });
const listRow = (checked) => ({ id: 1, name: 'Einkauf', item_total: 2, item_checked: checked });

test('liveRefreshPlan: bewegt sich nur der Haken, bleiben die Zeilen stehen - auch in anderer Reihenfolge', () => {
  const previous = [milk(0), bread(0)];
  // Der Server sortiert Abgehaktes ans Ende: die Antwort kommt in anderer Reihenfolge.
  const fresh = [bread(0), milk(1)];
  const plan = __test.liveRefreshPlan(previous, fresh);
  assert.equal(plan.rebuild, false, 'dieselben Artikel, dieselben Namen: kein Neuaufbau, keine Animation, kein Sprung');
  assert.deepEqual(plan.changed.map((i) => i.id), [10], 'nur die Zeile mit dem neuen Haken wird umgefaerbt');
});

test('liveRefreshPlan: ein neuer, fehlender, umbenannter oder umsortierter Artikel baut die Liste neu', () => {
  const previous = [milk(0), bread(0)];
  const rebuilds = {
    'dazugekommen':      [milk(0), bread(0), { id: 12, name: 'Eier', is_checked: 0, category: 'Sonstiges' }],
    'verschwunden':      [milk(0)],
    'umbenannt':         [{ ...milk(0), name: 'Hafermilch' }, bread(0)],
    'andere Kategorie':  [{ ...milk(0), category: 'Kuehlregal' }, bread(0)],
    'andere Menge':      [{ ...milk(0), quantity: '2 l' }, bread(0)],
    // Jemand hat die Milch nach unten gezogen: der Server antwortet in neuer
    // Reihenfolge, und `sort_order` traegt sie. Die Reihenfolge der Antwort
    // allein zaehlt nicht (siehe den Fall darueber) - der Rang schon.
    'umsortiert':        [bread(0), { ...milk(0), sort_order: 2 }],
  };
  for (const [why, fresh] of Object.entries(rebuilds)) {
    assert.equal(__test.liveRefreshPlan(previous, fresh).rebuild, true, why);
  }
  assert.equal(__test.liveRefreshPlan([], []).rebuild, false, 'leer zu leer ist keine Bewegung');
});

test('refreshFromFeed: die aktive Liste laedt Listen UND Artikel, eine andere nur die Listenzeile', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0), { id: 2, name: 'Baumarkt', item_total: 0, item_checked: 0 }];
  __test.state.items = [milk(0), bread(0)];

  const calls = [];
  globalThis.__apiStub = {
    get: async (path) => { calls.push(path); return { data: [listRow(1), { id: 2, name: 'Baumarkt', item_total: 3, item_checked: 0 }] }; },
    getWithSource: async (path) => { calls.push(path); return { data: { data: [bread(0), milk(1)] }, fromCache: false }; },
  };
  const signal = new AbortController().signal;

  await __test.refreshFromFeed(makeNullContainer(), 1, signal);
  assert.deepEqual([...calls].sort(), ['/shopping', '/shopping/1/items']);
  assert.equal(__test.state.items.find((i) => i.id === 10).is_checked, 1, 'der fremde Haken steht im Serverstand');
  assert.equal(__test.state.lists[0].item_checked, 1, 'der Zaehler im Reiter folgt');

  calls.length = 0;
  await __test.refreshFromFeed(makeNullContainer(), 2, signal);
  assert.deepEqual(calls, ['/shopping'], 'fuer eine andere Liste reicht der Zaehler - switchList laedt ohnehin frisch');
  assert.equal(__test.state.lists[1].item_total, 3);
  delete globalThis.__apiStub;
});

test('refreshFromFeed: ein Fehler beim Nachladen bleibt still und laesst den letzten Stand stehen', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0)];
  globalThis.__apiStub = {
    get: async () => { throw Object.assign(new Error('500'), { data: { error: 'kaputt' } }); },
    getWithSource: async () => { throw Object.assign(new Error('500'), { data: { error: 'kaputt' } }); },
  };
  const warnings = [];
  const origWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  await assert.doesNotReject(() => __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal));
  console.warn = origWarn;
  assert.equal(__test.state.items.length, 1, 'der Bestand bleibt');
  assert.equal(__test.state.itemsError, null, 'kein Fehlerbild fuer eine stille Auffrischung');
  // loadLists() faengt selbst und leert die Listen - eine stille Auffrischung
  // darf daraus weder leere Reiter noch einen Merker machen, der jede weitere
  // Meldung abweist.
  assert.equal(__test.state.lists.length, 1, 'die Reiter bleiben stehen');
  assert.equal(__test.state.listsError, null, 'kein Merker, der die naechste Meldung stumm schaltet');
  delete globalThis.__apiStub;
});

test('refreshFromFeed: scheitert nur die Listenzeile, kommt der frische Bestand trotzdem auf den Schirm', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0)];
  // Jemand anderes hat Eier dazugelegt; GET /shopping antwortet 500, die
  // Artikel kommen durch. `loadLists` faengt selbst, also hat `loadItems`
  // den Bestand schon eingetragen, wenn der Fehler der Listenzeile auffaellt.
  globalThis.__apiStub = {
    get: async () => { throw Object.assign(new Error('500'), { data: { error: 'kaputt' } }); },
    getWithSource: async () => ({ data: { data: [milk(0), eier()] }, fromCache: false }),
  };
  const asked = [];
  const container = { querySelector: (sel) => { asked.push(sel); return null; }, querySelectorAll: () => [] };
  const origError = console.error;
  console.error = () => {};
  await __test.refreshFromFeed(container, 1, new AbortController().signal);
  console.error = origError;
  assert.deepEqual(__test.state.items.map((i) => i.id), [10, 12], 'die Artikel-Antwort ist angewandt');
  // Ohne das Zeichnen hielte die Seite einen Stand, den keine spaetere Meldung
  // mehr zeichnet: `liveRefreshPlan` vergleicht Serverstand mit Serverstand,
  // und der naechste ist mit diesem deckungsgleich - die Eier erschienen nie.
  assert.ok(asked.includes('#items-list'), 'der frische Bestand wird gezeichnet');
  assert.equal(__test.state.listsError, null, 'kein Merker, der die naechste Meldung stumm schaltet');
  assert.equal(__test.state.lists.length, 1, 'die Reiter bleiben stehen');
  delete globalThis.__apiStub;
});

test('refreshFromFeed: scheitern die Artikel sofort und die Listenzeile SPAETER, bleibt kein Merker zurueck', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0)];
  const fail = () => Object.assign(new Error('500'), { data: { error: 'kaputt' } });
  // Die Ablehnung der Artikel kommt zuerst; die Listenzeile ist da noch
  // unterwegs und scheitert danach. Wer nur bis zur ersten Ablehnung wartet,
  // liest den Merker, bevor er gesetzt ist - und er bleibt dann stehen.
  globalThis.__apiStub = {
    get: () => new Promise((_, reject) => setTimeout(() => reject(fail()), 5)),
    getWithSource: async () => { throw fail(); },
  };
  const origWarn = console.warn;
  const origError = console.error;
  console.warn = () => {};
  console.error = () => {};
  await __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  await new Promise((r) => setTimeout(r, 25));
  console.warn = origWarn;
  console.error = origError;
  assert.equal(__test.state.listsError, null, 'der spaete Fehler der Listenzeile darf nicht stehen bleiben');
  assert.deepEqual(__test.state.lists.map((l) => l.id), [1], 'die Reiter bleiben stehen');
  // Und die naechste Meldung wird noch bedient.
  const calls = [];
  globalThis.__apiStub = {
    get: async (path) => { calls.push(path); return { data: [listRow(0)] }; },
    getWithSource: async (path) => { calls.push(path); return { data: { data: [milk(0)] }, fromCache: false }; },
  };
  await __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  assert.deepEqual([...calls].sort(), ['/shopping', '/shopping/1/items'], 'die naechste Meldung laedt');
  delete globalThis.__apiStub;
});

test('refreshFromFeed: die eigene, noch unbestaetigte Bearbeitung ueberlebt die Meldung des Feeds', async () => {
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0)];

  const gate = deferred();
  globalThis.__apiStub = {
    get: async () => ({ data: [listRow(0)] }),
    // Die Antwort kennt den Haken noch nicht: der eigene PATCH ist unterwegs.
    getWithSource: async () => ({ data: { data: [milk(0)] }, fromCache: false }),
    patch: () => gate.promise,
  };

  const toggling = __test.toggleShoppingItem(10, 0, makeNullContainer());
  await __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  assert.equal(__test.checkedOf(__test.state.items[0]), 1,
    'die Absicht ueberlagert den alten Serverstand - die Zeile springt nicht zurueck');
  assert.equal(__test.intents.size, 1, 'die Absicht steht, bis eine Antwort sie traegt');

  gate.resolve({ data: null });
  await toggling;
  delete globalThis.__apiStub;
});

test('refreshFromFeed: die Meldung der EIGENEN Aenderung erfuellt die Absicht, statt sie zurueckzudrehen', async () => {
  resetShoppingState();
  __test.intents.clear();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0)];

  globalThis.__apiStub = {
    get: async () => ({ data: [listRow(1)] }),
    getWithSource: async () => ({ data: { data: [milk(1)] }, fromCache: false }),
    patch: async () => ({ data: null }),
  };
  await __test.toggleShoppingItem(10, 0, makeNullContainer());
  assert.equal(__test.intents.size, 1);

  // Der Trigger meldet auch den eigenen Haken; die Antwort darauf traegt ihn.
  await __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  assert.equal(__test.intents.size, 0, 'die Antwort traegt den gewollten Wert - die Absicht ist erfuellt');
  assert.equal(__test.checkedOf(__test.state.items[0]), 1);
  delete globalThis.__apiStub;
});

test('refreshFromFeed: ein abgebrochener Aufbau zeichnet nichts mehr', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0)];
  const gate = deferred();
  globalThis.__apiStub = {
    get: async () => ({ data: [listRow(1)] }),
    getWithSource: () => gate.promise,
  };
  const ac = new AbortController();
  const refreshing = __test.refreshFromFeed(makeNullContainer(), 1, ac.signal);
  ac.abort(); // die Seite wird verlassen, waehrend die Antwort unterwegs ist
  gate.resolve({ data: { data: [milk(1)] }, fromCache: false });
  await refreshing;
  assert.equal(__test.state.lists[0].item_checked, 1,
    'der Serverstand kommt an - er ist die Wahrheit, gleich wer sie noch anschaut');
  delete globalThis.__apiStub;
});

test('refreshFromFeed: ist die aktive Liste weg, wechselt der Zettel auf die erste verbliebene', async () => {
  resetShoppingState();
  __test.state.activeListId = 1;
  __test.state.lists = [listRow(0), { id: 2, name: 'Baumarkt', item_total: 0, item_checked: 0 }];
  __test.state.items = [milk(0)];
  const calls = [];
  globalThis.__apiStub = {
    // Liste 1 hat jemand anderes geloescht: die Antwort kennt nur noch Liste 2.
    get: async (path) => { calls.push(path); return { data: [{ id: 2, name: 'Baumarkt', item_total: 1, item_checked: 0 }] }; },
    getWithSource: async (path) => { calls.push(path); return { data: { data: [bread(0)], list: { id: 2, name: 'Baumarkt' } }, fromCache: false }; },
  };
  await __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  assert.equal(__test.state.activeListId, 2, 'die erste verbliebene Liste wird aktiv');
  assert.ok(calls.includes('/shopping/2/items'), 'und geladen');
  assert.deepEqual(__test.state.items.map((i) => i.id), [11]);
  delete globalThis.__apiStub;
});

// --------------------------------------------------------
// Undo-Fenster gegen eine Live-Auffrischung (Review zu PR #1109, Punkt 1 und 2)
//
// Der DELETE geht erst, wenn das Fenster zu ist. Landet in den fuenf Sekunden
// eine Auffrischung, hat der Server den Artikel noch - und `loadItems` brachte
// ihn zurueck, unter dem Toast, der ihn als geloescht meldet. Die Quittung des
// DELETE rueckte die Marke danach vor, und keine Abfrage holte das nach.
// --------------------------------------------------------

/** Faengt das Undo-Fenster ab: der Test schliesst es selbst oder nimmt zurueck. */
function captureUndo() {
  const box = { last: null };
  globalThis.__undoStub = (opts) => { box.last = opts; };
  return box;
}

test('eine Auffrischung im Undo-Fenster bringt den geloeschten Artikel NICHT zurueck', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0), bread(0)];
  global.window.yuvomi.showToast = () => {};
  const undo = captureUndo();
  const deletes = [];
  globalThis.__apiStub = {
    get: async () => ({ data: [listRow(0)] }),
    // Der Server hat die Milch noch - der DELETE ist ja noch nicht raus.
    getWithSource: async () => ({ data: { data: [milk(0), bread(1)] }, fromCache: false }),
    delete: async (path) => { deletes.push(path); return { data: null, list_change: { list_id: 1, before: 5, after: 6 } }; },
  };

  __test.deleteItemUndoable(10, makeNullContainer());
  assert.deepEqual(__test.state.items.map((i) => i.id), [11], 'die Zeile ist sofort weg');
  assert.ok(__test.pendingRemovals.has(10), 'und als schwebend vermerkt');

  await __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  assert.deepEqual(__test.state.items.map((i) => i.id), [11], 'die Auffrischung laesst die Milch draussen');
  assert.equal(__test.state.items[0].is_checked, 1, 'traegt aber den fremden Haken am Brot ein');
  assert.equal(__test.state.lists[0].item_total, 1, 'der Zaehler zaehlt die Milch nicht wieder mit');

  await undo.last.commit({ keepalive: false });
  assert.deepEqual(deletes, ['/shopping/items/10']);
  assert.equal(__test.pendingRemovals.size, 0, 'mit dem DELETE ist nichts mehr schwebend');
  assert.deepEqual(__test.state.items.map((i) => i.id), [11], 'und der Bestand ist der Serverstand nach dem DELETE');

  delete globalThis.__apiStub;
  delete globalThis.__undoStub;
  delete global.window.yuvomi.showToast;
});

test('Zuruecknehmen nach einer Auffrischung im Fenster bringt den Artikel genau EINMAL zurueck', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0), bread(0)];
  global.window.yuvomi.showToast = () => {};
  const undo = captureUndo();
  globalThis.__apiStub = {
    get: async () => ({ data: [listRow(0)] }),
    getWithSource: async () => ({ data: { data: [milk(0), bread(0)] }, fromCache: false }),
  };

  __test.deleteItemUndoable(10, makeNullContainer());
  await __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  undo.last.restore();

  assert.deepEqual(__test.state.items.map((i) => i.id), [10, 11], 'einmal Milch, nicht zweimal');
  assert.equal(__test.pendingRemovals.size, 0, 'nichts mehr schwebend');
  assert.equal(__test.state.lists[0].item_total, 2, 'der Zaehler steht wieder auf dem Serverstand');

  // Die naechste Auffrischung traegt die Milch wieder - sie ist nicht mehr schwebend.
  await __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  assert.deepEqual(__test.state.items.map((i) => i.id), [10, 11]);

  delete globalThis.__apiStub;
  delete globalThis.__undoStub;
  delete global.window.yuvomi.showToast;
});

test('ein fehlgeschlagener DELETE raeumt die Schwebe und bringt die Zeile zurueck', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0), bread(0)];
  global.window.yuvomi.showToast = () => {};
  const undo = captureUndo();
  globalThis.__apiStub = {
    delete: async () => { throw Object.assign(new Error('500'), { data: { error: 'kaputt' } }); },
  };

  __test.deleteItemUndoable(10, makeNullContainer());
  await assert.rejects(() => undo.last.commit({ keepalive: false }));
  assert.equal(__test.pendingRemovals.size, 0, 'der Fehlschlag laesst nichts schwebend zurueck');
  // scheduleUndoableDelete ruft bei einem Fehlschlag restore - hier von Hand.
  undo.last.restore(new Error('500'));
  assert.deepEqual(__test.state.items.map((i) => i.id), [10, 11]);

  delete globalThis.__apiStub;
  delete globalThis.__undoStub;
  delete global.window.yuvomi.showToast;
});

test('Abgehakte loeschen: die Auffrischung im Fenster bringt sie nicht zurueck, das Zuruecknehmen nicht doppelt', async () => {
  resetShoppingState();
  __test.state.lists = [{ ...listRow(2), item_total: 3 }];
  __test.state.items = [milk(1), bread(1), eier()];
  global.window.yuvomi.showToast = () => {};
  const undo = captureUndo();
  const deletes = [];
  globalThis.__apiStub = {
    get: async () => ({ data: [{ ...listRow(2), item_total: 3 }] }),
    getWithSource: async () => ({ data: { data: [milk(1), bread(1), eier()] }, fromCache: false }),
    delete: async (path) => { deletes.push(path); return { data: null, list_change: { list_id: 1, before: 5, after: 6 } }; },
  };

  __test.clearCheckedUndoable(makeNullContainer());
  assert.deepEqual(__test.state.items.map((i) => i.id), [12]);
  assert.equal(__test.pendingRemovals.size, 2);

  await __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  assert.deepEqual(__test.state.items.map((i) => i.id), [12], 'die Abgehakten bleiben draussen');
  assert.equal(__test.state.lists[0].item_total, 1, 'der Zaehler ohne die Abgehakten');
  assert.equal(__test.state.lists[0].item_checked, 0);

  undo.last.restore();
  assert.deepEqual(__test.state.items.map((i) => i.id), [10, 11, 12], 'jede genau einmal zurueck');
  assert.equal(__test.pendingRemovals.size, 0);
  assert.equal(__test.state.lists[0].item_total, 3);
  assert.equal(__test.state.lists[0].item_checked, 2);
  assert.deepEqual(deletes, [], 'zurueckgenommen - kein DELETE');

  delete globalThis.__apiStub;
  delete globalThis.__undoStub;
  delete global.window.yuvomi.showToast;
});

test('Abgehakte loeschen: das Schliessen des Fensters raeumt die Schwebe', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(1)];
  __test.state.items = [milk(1), bread(0)];
  global.window.yuvomi.showToast = () => {};
  const undo = captureUndo();
  globalThis.__apiStub = {
    delete: async () => ({ data: null, list_change: { list_id: 1, before: 5, after: 6 } }),
  };
  __test.clearCheckedUndoable(makeNullContainer());
  await undo.last.commit({ keepalive: false });
  assert.equal(__test.pendingRemovals.size, 0);
  delete globalThis.__apiStub;
  delete globalThis.__undoStub;
  delete global.window.yuvomi.showToast;
});

// --------------------------------------------------------
// Eine Antwort, die VOR dem DELETE begann und NACH ihm eintrifft (Review zu
// PR #1109, Runde 3)
//
// Das Fenster oeffnet die Live-Auffrischung selbst: eine Abfrage stoesst
// `loadItems` an, und das Undo-Fenster schliesst, waehrend der GET noch
// unterwegs ist. Raeumte der Erfolg des DELETE die Schwebe sofort, traege die
// Antwort den Artikel zurueck - und er bliebe, weil die Quittung die Marke
// vorgerueckt hat und keine Abfrage mehr nachlaedt. Die Reihenfolge der
// Antworten steht in jedem Fall unten von Hand fest.
// --------------------------------------------------------

test('ein GET, der VOR dem DELETE begann und NACH ihm antwortet, bringt die Zeile nicht zurueck', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0), bread(0)];
  global.window.yuvomi.showToast = () => {};
  const undo = captureUndo();
  let releaseGet;
  globalThis.__apiStub = {
    get: async () => ({ data: [listRow(0)] }),
    // Der GET hat den Server gelesen, bevor der DELETE ankam: die Milch ist noch da.
    getWithSource: () => new Promise((resolve) => {
      releaseGet = () => resolve({ data: { data: [milk(0), bread(0)] }, fromCache: false });
    }),
    delete: async () => ({ data: null, list_change: { list_id: 1, before: 5, after: 6 } }),
  };

  __test.deleteItemUndoable(10, makeNullContainer());
  const refresh = __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  await new Promise((r) => setImmediate(r));
  await undo.last.commit({ keepalive: false });
  assert.ok(__test.pendingRemovals.has(10), 'bestaetigt, aber noch nicht geraeumt: ein aelterer GET ist unterwegs');
  releaseGet();
  await refresh;
  assert.deepEqual(__test.state.items.map((i) => i.id), [11], 'die aeltere Antwort bringt die Milch nicht zurueck');
  assert.equal(__test.pendingRemovals.size, 0, 'mit der letzten aelteren Antwort ist die Schwebe geraeumt');

  delete globalThis.__apiStub;
  delete globalThis.__undoStub;
  delete global.window.yuvomi.showToast;
});

test('ein Listen-Laden, das VOR dem DELETE begann und NACH ihm antwortet, zaehlt den Artikel nicht mehr mit', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(1)];
  __test.state.items = [milk(1), bread(0)];
  global.window.yuvomi.showToast = () => {};
  const undo = captureUndo();
  let releaseLists;
  globalThis.__apiStub = {
    // Die Listenzeile vom Server VOR dem DELETE: zwei Artikel, einer abgehakt.
    get: () => new Promise((resolve) => { releaseLists = () => resolve({ data: [listRow(1)] }); }),
    getWithSource: async () => ({ data: { data: [milk(1), bread(0)] }, fromCache: false }),
    delete: async () => ({ data: null, list_change: { list_id: 1, before: 5, after: 6 } }),
  };

  __test.deleteItemUndoable(10, makeNullContainer());
  assert.equal(__test.state.lists[0].item_total, 1);
  const refresh = __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  await new Promise((r) => setImmediate(r));
  await undo.last.commit({ keepalive: false });
  releaseLists();
  await refresh;
  assert.equal(__test.state.lists[0].item_total, 1, 'der Zaehler traegt den Serverstand ohne die Milch');
  assert.equal(__test.state.lists[0].item_checked, 0);
  assert.deepEqual(__test.state.items.map((i) => i.id), [11]);
  assert.equal(__test.pendingRemovals.size, 0);

  delete globalThis.__apiStub;
  delete globalThis.__undoStub;
  delete global.window.yuvomi.showToast;
});

test('Abgehakte loeschen: ein GET, der VOR dem DELETE begann und NACH ihm antwortet, bringt sie nicht zurueck', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(2)];
  __test.state.items = [milk(1), bread(1)];
  global.window.yuvomi.showToast = () => {};
  const undo = captureUndo();
  let releaseGet;
  globalThis.__apiStub = {
    get: async () => ({ data: [listRow(2)] }),
    getWithSource: () => new Promise((resolve) => {
      releaseGet = () => resolve({ data: { data: [milk(1), bread(1)] }, fromCache: false });
    }),
    delete: async () => ({ data: null, deleted: 2, list_change: { list_id: 1, before: 5, after: 6 } }),
  };

  __test.clearCheckedUndoable(makeNullContainer());
  const refresh = __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  await new Promise((r) => setImmediate(r));
  await undo.last.commit({ keepalive: false });
  releaseGet();
  await refresh;
  assert.deepEqual(__test.state.items, [], 'die aeltere Antwort bringt keine der Abgehakten zurueck');
  assert.equal(__test.state.lists[0].item_total, 0);
  assert.equal(__test.pendingRemovals.size, 0);

  delete globalThis.__apiStub;
  delete globalThis.__undoStub;
  delete global.window.yuvomi.showToast;
});

test('eine NACH dem DELETE begonnene Antwort ist die Wahrheit des Servers - auch wenn eine aeltere noch unterwegs ist', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0), bread(0)];
  global.window.yuvomi.showToast = () => {};
  const undo = captureUndo();
  const gates = [];
  globalThis.__apiStub = {
    get: async () => ({ data: [listRow(0)] }),
    getWithSource: () => new Promise((resolve) => { gates.push(resolve); }),
    delete: async () => ({ data: null, list_change: { list_id: 1, before: 5, after: 6 } }),
  };

  __test.deleteItemUndoable(10, makeNullContainer());
  const older = __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  await new Promise((r) => setImmediate(r));
  await undo.last.commit({ keepalive: false });
  const newer = __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  await new Promise((r) => setImmediate(r));
  assert.equal(gates.length, 2);

  // Die juengere Antwort zuerst. Sie traegt die Milch - was der Server nach dem
  // DELETE sagt, gilt, die Schwebe filtert sie NICHT mehr (jemand koennte sie
  // neu angelegt haben; im Test steht dafuer dieselbe Id).
  gates[1]({ data: { data: [milk(0), bread(0)] }, fromCache: false });
  await newer;
  assert.deepEqual(__test.state.items.map((i) => i.id), [10, 11], 'die juengere Antwort wird ungefiltert angewandt');

  // Die aeltere danach: sie fasst den Stand nicht mehr an (Ladeordnung).
  gates[0]({ data: { data: [bread(0)] }, fromCache: false });
  await older;
  assert.deepEqual(__test.state.items.map((i) => i.id), [10, 11], 'die aeltere Antwort ueberschreibt die juengere nicht');
  assert.equal(__test.pendingRemovals.size, 0, 'nichts mehr unterwegs, nichts mehr schwebend');

  delete globalThis.__apiStub;
  delete globalThis.__undoStub;
  delete global.window.yuvomi.showToast;
});

test('ein fehlgeschlagener DELETE raeumt sofort, auch wenn ein aelterer GET noch unterwegs ist', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0), bread(0)];
  global.window.yuvomi.showToast = () => {};
  const undo = captureUndo();
  let releaseGet;
  globalThis.__apiStub = {
    get: async () => ({ data: [listRow(0)] }),
    getWithSource: () => new Promise((resolve) => {
      releaseGet = () => resolve({ data: { data: [milk(0), bread(0)] }, fromCache: false });
    }),
    delete: async () => { throw Object.assign(new Error('500'), { data: { error: 'kaputt' } }); },
  };

  __test.deleteItemUndoable(10, makeNullContainer());
  const refresh = __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  await new Promise((r) => setImmediate(r));
  await assert.rejects(() => undo.last.commit({ keepalive: false }));
  assert.equal(__test.pendingRemovals.size, 0, 'der Server hat die Milch noch - nichts ist schwebend');
  undo.last.restore(new Error('500'));
  assert.deepEqual(__test.state.items.map((i) => i.id), [10, 11], 'restore bringt die Zeile zurueck');
  releaseGet();
  await refresh;
  assert.deepEqual(__test.state.items.map((i) => i.id), [10, 11], 'und die Antwort traegt sie genau einmal');
  assert.equal(__test.state.lists[0].item_total, 2);

  delete globalThis.__apiStub;
  delete globalThis.__undoStub;
  delete global.window.yuvomi.showToast;
});

// --------------------------------------------------------
// Abgehakte loeschen (Review zu PR #1109, Runden 3 und 4): der DELETE nennt
// die Artikel, die die Seite entfernt hat - ein Haken, den jemand anderes im
// Undo-Fenster setzt, geht so nicht mit. Hat jemand einen der unseren im
// Fenster zurueckgeholt, behaelt der Server ihn, und die Quittung darf die
// Marke dann nicht vorruecken, sonst laedt keine Abfrage die Zeile her.
// --------------------------------------------------------

test('Abgehakte loeschen: der DELETE nennt genau die Artikel, die die Seite entfernt hat', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(2)];
  __test.state.items = [milk(1), bread(1), eier()];
  global.window.yuvomi.showToast = () => {};
  const undo = captureUndo();
  const sent = [];
  globalThis.__apiStub = {
    delete: async (path, opts) => {
      sent.push({ path, keepalive: opts.keepalive, body: JSON.parse(opts.body) });
      return { deleted: 2, list_change: { list_id: 1, before: 4, after: 5 } };
    },
  };
  try {
    __test.clearCheckedUndoable(makeNullContainer());
    await undo.last.commit({ keepalive: true });
    assert.deepEqual(sent, [{ path: '/shopping/1/items/checked', keepalive: true, body: { ids: [10, 11] } }],
      'nicht "alles, was beim Eintreffen abgehakt ist" - und die Fetch-Option bleibt erhalten');
  } finally {
    delete globalThis.__apiStub;
    delete globalThis.__undoStub;
    delete global.window.yuvomi.showToast;
  }
});

/** Feed samt Stubs: liefert, ob die naechste Abfrage bei `version` nachlaedt. */
async function reloadsOnNextPoll({ deleted, version }) {
  resetShoppingState();
  __test.state.lists = [listRow(1)];
  __test.state.items = [milk(1), bread(0)];
  global.window.yuvomi.showToast = () => {};
  const undo = captureUndo();
  let versions = [{ list_id: 1, version: 4 }];
  const calls = [];
  globalThis.__apiStub = {
    get: async (path) => {
      calls.push(path);
      if (path === '/shopping/versions') return { data: versions };
      return { data: [listRow(0)] };
    },
    getWithSource: async (path) => { calls.push(path); return { data: { data: [bread(0)] }, fromCache: false }; },
    delete: async () => ({ deleted, list_change: { list_id: 1, before: 4, after: 5 } }),
  };
  const route = new AbortController();
  try {
    __test.wireLiveUpdates(makeNullContainer(), route.signal);
    await settle(); // die erste Abfrage setzt die Marke auf 4

    __test.clearCheckedUndoable(makeNullContainer()); // entfernt EINEN Artikel
    await undo.last.commit({ keepalive: false });

    versions = [{ list_id: 1, version }];
    calls.length = 0;
    await __test.getLiveFeedForTest().poll();
    await settle();
    return calls.includes('/shopping/1/items');
  } finally {
    route.abort();
    __test.abortLiveUpdatesForTest();
    delete globalThis.__apiStub;
    delete globalThis.__undoStub;
    delete global.window.yuvomi.showToast;
  }
}

test('Abgehakte loeschen: hat der Server genau so viele entfernt wie die Seite, erspart die Quittung das Nachladen', async () => {
  assert.equal(await reloadsOnNextPoll({ deleted: 1, version: 5 }), false);
});

test('Abgehakte loeschen: hat der Server WENIGER entfernt als die Seite, laedt die naechste Abfrage nach', async () => {
  assert.equal(await reloadsOnNextPoll({ deleted: 0, version: 5 }), true,
    'die Zeile, die jemand im Undo-Fenster zurueckgeholt hat, kommt nur durch das Nachladen her');
});

// --------------------------------------------------------
// Mehr Abgehakte als ein DELETE fassen darf (#2810, Folge 5b): das Schema nimmt
// hoechstens MAX_SHOPPING_ITEMS Ids. Die Seite teilt, schickt alle Happen im
// selben Takt ab (beim Verlassen der Seite laeuft nach dem ersten `await`
// nichts mehr) und quittiert nur, wenn die Summe von `deleted` ihre eigene
// Zahl ist - nichts wird still verworfen.
// --------------------------------------------------------

/** Untyped handles on the stubs and the page state, as the older cases use them. */
const stubs = /** @type {any} */ (globalThis);
const page = /** @type {any} */ (__test);
const win = /** @type {any} */ (global.window);

/** @param {number} n */
const manyChecked = (n) => Array.from({ length: n }, (_, i) => ({
  id: 100 + i, name: `Artikel ${i}`, is_checked: 1, category: 'Sonstiges', sort_order: i,
}));

test('Abgehakte loeschen: die Happengroesse ist die Grenze des Schemas', async () => {
  const { MAX_SHOPPING_ITEMS } = await import('../server/openapi/array-limits.js');
  const { buildOpenApiSpec } = await import('../server/openapi.js');
  const spec = /** @type {any} */ (buildOpenApiSpec({}, 'test'));
  const ids = spec.components.schemas.ShoppingCheckedDeleteInput.properties.ids;
  assert.equal(ids.maxItems, MAX_SHOPPING_ITEMS);
  assert.equal(page.CHECKED_DELETE_BATCH, MAX_SHOPPING_ITEMS);
  // Der groesste keepalive-Rumpf bleibt mit Abstand unter 64 KiB, auch bei
  // Ids an der Grenze der JSON-sicheren Zahlen.
  const worst = JSON.stringify({ ids: Array.from({ length: MAX_SHOPPING_ITEMS }, () => Number.MAX_SAFE_INTEGER) });
  assert.ok(Buffer.byteLength(worst) < 32 * 1024, `${Buffer.byteLength(worst)} Bytes`);
});

test('Abgehakte loeschen: mehr als ein Happen geht in mehreren DELETEs raus, alle im selben Takt', async () => {
  resetShoppingState();
  const batch = page.CHECKED_DELETE_BATCH;
  const items = manyChecked(batch * 2 + 5);
  page.state.lists = [{ id: 1, name: 'Einkauf', item_total: items.length, item_checked: items.length }];
  page.state.items = items;
  win.yuvomi.showToast = () => {};
  const undo = /** @type {any} */ (captureUndo());
  /** @type {{ path: string, keepalive: boolean, ids: number[] }[]} */
  const sent = [];
  /** @type {Array<() => void>} */
  const gates = [];
  stubs.__apiStub = {
    delete: (/** @type {string} */ path, /** @type {any} */ opts) => {
      const body = JSON.parse(opts.body);
      sent.push({ path, keepalive: opts.keepalive, ids: body.ids });
      const gate = /** @type {any} */ (deferred());
      gates.push(() => gate.resolve({ deleted: body.ids.length, list_change: { list_id: 1, before: gates.length, after: gates.length + 1 } }));
      return gate.promise;
    },
  };
  try {
    page.clearCheckedUndoable(makeNullContainer());
    const committing = undo.last.commit({ keepalive: true });
    // Noch keine Antwort da, und doch sind alle drei unterwegs.
    assert.equal(sent.length, 3, 'alle Happen sind abgeschickt, bevor eine Antwort kommt');
    assert.deepEqual(sent.map((s) => s.ids.length), [batch, batch, 5]);
    assert.ok(sent.every((s) => s.path === '/shopping/1/items/checked' && s.keepalive === true));
    assert.deepEqual(sent.flatMap((s) => s.ids), items.map((i) => i.id), 'jede Id genau einmal, in ihrer Reihenfolge');
    gates.forEach((open) => open());
    await committing;
  } finally {
    delete stubs.__apiStub;
    delete stubs.__undoStub;
    delete win.yuvomi.showToast;
  }
});

/**
 * Wie reloadsOnNextPoll, aber mit drei Happen; `short` zieht einem Happen eine Zeile ab.
 * @param {{ short: boolean }} options
 */
async function reloadsAfterBatches({ short }) {
  resetShoppingState();
  const batch = page.CHECKED_DELETE_BATCH;
  const items = manyChecked(batch * 2 + 5);
  page.state.lists = [{ id: 1, name: 'Einkauf', item_total: items.length, item_checked: items.length }];
  page.state.items = items;
  win.yuvomi.showToast = () => {};
  const undo = /** @type {any} */ (captureUndo());
  let versions = [{ list_id: 1, version: 4 }];
  /** @type {string[]} */
  const calls = [];
  let next = 4;
  stubs.__apiStub = {
    get: async (/** @type {string} */ path) => {
      calls.push(path);
      if (path === '/shopping/versions') return { data: versions };
      return { data: [listRow(0)] };
    },
    getWithSource: async (/** @type {string} */ path) => { calls.push(path); return { data: { data: [] }, fromCache: false }; },
    delete: async (/** @type {string} */ _path, /** @type {any} */ opts) => {
      const n = JSON.parse(opts.body).ids.length;
      const before = next;
      next += 1;
      return { deleted: short && before === 5 ? n - 1 : n, list_change: { list_id: 1, before, after: next } };
    },
  };
  const route = new AbortController();
  try {
    page.wireLiveUpdates(makeNullContainer(), route.signal);
    await settle();
    page.clearCheckedUndoable(makeNullContainer());
    await undo.last.commit({ keepalive: false });
    versions = [{ list_id: 1, version: 7 }];
    calls.length = 0;
    await page.getLiveFeedForTest().poll();
    await settle();
    return calls.includes('/shopping/1/items');
  } finally {
    route.abort();
    page.abortLiveUpdatesForTest();
    delete stubs.__apiStub;
    delete stubs.__undoStub;
    delete win.yuvomi.showToast;
  }
}

test('Abgehakte loeschen in Happen: stimmt die Summe, quittiert jeder Happen, und nichts laedt nach', async () => {
  assert.equal(await reloadsAfterBatches({ short: false }), false);
});

test('Abgehakte loeschen in Happen: fehlt in einem Happen eine Zeile, laedt die naechste Abfrage nach', async () => {
  assert.equal(await reloadsAfterBatches({ short: true }), true);
});

test('loadItems: die Laufnummer der Artikel-Antwort wird der Stand des Feeds - in beide Richtungen', async () => {
  const run = async ({ feedSays, itemsCarry, thenFeedSays }) => {
    resetShoppingState();
    __test.state.lists = [listRow(0)];
    __test.state.items = [];
    let versions = [{ list_id: 1, version: feedSays }];
    const calls = [];
    globalThis.__apiStub = {
      get: async (path) => {
        calls.push(path);
        if (path === '/shopping/versions') return { data: versions };
        return { data: [listRow(0)] };
      },
      getWithSource: async (path) => { calls.push(path); return { data: { data: [milk(0)], version: itemsCarry }, fromCache: false }; },
    };
    const route = new AbortController();
    try {
      __test.wireLiveUpdates(makeNullContainer(), route.signal);
      await settle(); // die Laufnummern-Antwort setzt die Marke
      await __test.loadItems(1); // die Artikel-Antwort sagt, welchen Stand die Seite haelt
      calls.length = 0;
      versions = [{ list_id: 1, version: thenFeedSays }];
      await __test.getLiveFeedForTest().poll();
      await settle();
      return calls.includes('/shopping/1/items');
    } finally {
      route.abort();
      __test.abortLiveUpdatesForTest();
      delete globalThis.__apiStub;
    }
  };
  // Beim Oeffnen laufen beide Anfragen nebeneinander, und keine Reihenfolge ist
  // die sichere: kam die Laufnummern-Antwort zuerst (4) und die Artikel danach
  // (5), hat die Seite die 5 schon - die naechste Abfrage laedt nicht umsonst.
  assert.equal(await run({ feedSays: 4, itemsCarry: 5, thenFeedSays: 5 }), false,
    'die Artikel-Antwort war die juengere: nichts nachzuladen');
  // Kam die Laufnummern-Antwort danach (6) und die Artikel davor (5), hat
  // jemand zwischen den beiden geschrieben - ohne `hold` stuende die Marke
  // schon auf 6, und die Aenderung fiele bis zur uebernaechsten durch.
  assert.equal(await run({ feedSays: 6, itemsCarry: 5, thenFeedSays: 6 }), true,
    'die Artikel-Antwort war die aeltere: die Aenderung dazwischen wird nachgeladen');
});

/** Kleinstes Panel fuer den Artikeldialog: Felder mit Wert, ein Formular mit submit-Handler. */
function makeDialogPanel(values) {
  const fields = {};
  for (const [id, value] of Object.entries(values)) fields[`#${id}`] = { value, addEventListener() {} };
  const handlers = {};
  const form = { addEventListener(type, fn) { handlers[type] = fn; } };
  return {
    querySelector(sel) {
      if (sel === '#item-details-form') return form;
      return fields[sel] ?? null;
    },
    submit: () => handlers.submit({ preventDefault() {} }),
  };
}

const dialogFields = (name, qty = '') => ({
  'item-details-name': name, 'item-details-qty': qty, 'item-details-cat': 'Sonstiges',
  'item-details-url': '', 'item-details-notes': '', 'item-details-price': '', 'item-details-store': '',
  'item-details-link': '', 'item-details-cancel': '',
});

test('an en-US comma price replaces an existing shopping price without clearing it (#2170)', async () => {
  const previousLocale = globalThis.__formatLocale;
  globalThis.__formatLocale = 'en-US';
  resetShoppingState();
  __test.state.currency = 'EUR';
  __test.state.lists = [listRow(0)];
  __test.state.items = [{ ...milk(0), price_cents: 499 }];
  __test.state.categories = [{ id: 1, name: 'Sonstiges' }];
  let onSave;
  const writes = [];
  globalThis.__openModal = opts => { onSave = opts.onSave; };
  globalThis.__apiStub = {
    get: async () => ({ data: [listRow(0)] }),
    patch: async (_path, body) => {
      writes.push(body);
      return { data: { ...milk(0), ...body }, list_change: { list_id: 1, before: 6, after: 7 } };
    },
  };
  try {
    __test.openItemDetails(10, makeNullContainer());
    const panel = makeDialogPanel({ ...dialogFields('Milch'), 'item-details-price': '1,99' });
    onSave(panel);
    await panel.submit();
    assert.equal(writes.length, 1);
    assert.equal(writes[0].price_cents, 199);
    assert.equal(__test.state.items.find(item => item.id === 10).price_cents, 199);
  } finally {
    if (previousLocale === undefined) delete globalThis.__formatLocale;
    else globalThis.__formatLocale = previousLocale;
    delete globalThis.__apiStub;
    delete globalThis.__openModal;
  }
});

test('Speichern im Artikeldialog nach einer Auffrischung trifft die Zeile im BESTAND, nicht das alte Objekt', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0), bread(0)];
  __test.state.categories = [{ id: 1, name: 'Sonstiges' }, { id: 2, name: 'Backwaren' }];
  let onSave = null;
  globalThis.__openModal = (opts) => { onSave = opts.onSave; };
  globalThis.__apiStub = {
    get: async () => ({ data: [listRow(0)] }),
    // Die Auffrischung ersetzt den Bestand durch NEUE Objekte (fremder Haken am Brot).
    getWithSource: async () => ({ data: { data: [milk(0), bread(1)] }, fromCache: false }),
    patch: async (path, payload) => ({
      data: { ...milk(0), ...payload },
      list_change: { list_id: 1, before: 6, after: 7 },
    }),
  };

  __test.openItemDetails(10, makeNullContainer());
  assert.equal(typeof onSave, 'function', 'der Dialog ist offen');
  const panel = makeDialogPanel(dialogFields('Hafermilch', '2'));
  onSave(panel);

  // Waehrend der Dialog offen ist, meldet der Feed die Liste.
  await __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  await panel.submit();

  const zeile = __test.state.items.find((i) => i.id === 10);
  assert.equal(zeile.name, 'Hafermilch', 'die Bearbeitung steht im Bestand, aus dem die Liste zeichnet');
  assert.equal(zeile.quantity, '2');
  assert.equal(__test.state.items.find((i) => i.id === 11).is_checked, 1, 'der fremde Haken bleibt');

  delete globalThis.__apiStub;
  delete globalThis.__openModal;
});

test('Speichern im Artikeldialog: ist der Artikel inzwischen weg, wirft das Speichern nicht', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0)];
  __test.state.categories = [{ id: 1, name: 'Sonstiges' }];
  let onSave = null;
  globalThis.__openModal = (opts) => { onSave = opts.onSave; };
  globalThis.__apiStub = {
    get: async () => ({ data: [listRow(0)] }),
    getWithSource: async () => ({ data: { data: [] }, fromCache: false }),
    patch: async (path, payload) => ({ data: { ...milk(0), ...payload }, list_change: { list_id: 1, before: 6, after: 7 } }),
  };
  __test.openItemDetails(10, makeNullContainer());
  const panel = makeDialogPanel(dialogFields('Hafermilch'));
  onSave(panel);
  await __test.refreshFromFeed(makeNullContainer(), 1, new AbortController().signal);
  await assert.doesNotReject(() => panel.submit());
  assert.deepEqual(__test.state.items, [], 'kein Geisterobjekt im Bestand');
  delete globalThis.__apiStub;
  delete globalThis.__openModal;
});

test('Artikeldialog: Loeschen steht links im Fuss und geht den Weg mit Rueckgaengig (A4 P1-1)', () => {
  // Am Touchgeraet war die Wischgeste der einzige Weg, EINEN Artikel zu
  // loeschen (WCAG 2.5.1) - VoiceOver faengt sie ab. Der Dialogfuss traegt
  // jetzt Loeschen wie Mahlzeit und Rezept, und es loescht widerrufbar.
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0), bread(0)];
  __test.state.categories = [{ id: 1, name: 'Sonstiges' }];
  let opts = null;
  let undo = null;
  const closed = [];
  globalThis.__openModal = (o) => { opts = o; };
  globalThis.__undoStub = (o) => { undo = o; };
  globalThis.__closeModal = (...args) => { closed.push(args[0] ?? {}); };
  try {
    __test.openItemDetails(10, makeNullContainer());
    const footer = /<div class="modal-panel__footer[^"]*">([\s\S]*?)<\/div>/.exec(mountedMarkup(/** @type {any} */ (opts)))?.[1] ?? '';
    const del = footer.indexOf('id="item-details-delete"');
    assert.ok(del >= 0, 'der Fuss traegt einen Loeschen-Knopf');
    assert.match(footer, /class="btn btn--danger-outline" id="item-details-delete"/, 'Kanon: btn--danger-outline wie Mahlzeit');
    assert.ok(del < footer.indexOf('id="item-details-cancel"'), 'Loeschen steht links vor Abbrechen');

    const clicks = {};
    const panel = makeDialogPanel(dialogFields('Milch'));
    const base = panel.querySelector;
    panel.querySelector = (sel) => (sel === '#item-details-delete'
      ? { addEventListener(type, fn) { clicks[type] = fn; } }
      : base(sel));
    opts.onSave(panel);
    assert.equal(typeof clicks.click, 'function', 'der Knopf ist verdrahtet');
    clicks.click();
    assert.deepEqual(closed, [{ force: true }], 'der Dialog schliesst ohne Verwerfen-Rueckfrage');
    assert.ok(!__test.state.items.some((i) => i.id === 10), 'die Zeile geht sofort');
    assert.equal(typeof undo?.restore, 'function', 'mit Rueckgaengig wie der Wisch-Pfad');
    assert.match(undo.message, /Milch|itemDeletedToast/, 'der Toast nennt den Artikel');
  } finally {
    delete globalThis.__openModal;
    delete globalThis.__undoStub;
    delete globalThis.__closeModal;
  }
});

/** Zwei Makrotasks reichen, damit die Warteschlange Stub-Antworten verarbeitet hat. */
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); };

test('wireLiveUpdates: die Abfrage haengt am Router-Signal, eine bewegte Nummer laedt nach, die eigene Quittung erspart das Nachladen', async () => {
  resetShoppingState();
  __test.state.lists = [listRow(0)];
  __test.state.items = [milk(0)];

  let versions = [{ list_id: 1, version: 4 }];
  const calls = [];
  globalThis.__apiStub = {
    get: async (path) => {
      calls.push(path);
      if (path === '/shopping/versions') return { data: versions };
      return { data: [listRow(1)] };
    },
    getWithSource: async (path) => { calls.push(path); return { data: { data: [milk(1)] }, fromCache: false }; },
    patch: async () => ({ data: null, list_change: { list_id: 1, before: 4, after: 6 } }),
  };

  const route = new AbortController();
  try {
    __test.wireLiveUpdates(makeNullContainer(), route.signal);
    await settle();
    assert.deepEqual(calls, ['/shopping/versions'], 'die erste Abfrage setzt nur die Marken');

    // Der eigene Haken: die Quittung rueckt die Marke auf 6 - die naechste
    // Abfrage sieht 6 und laedt NICHT nach.
    await __test.toggleShoppingItem(10, 0, makeNullContainer());
    versions = [{ list_id: 1, version: 6 }];
    calls.length = 0;
    await __test.getLiveFeedForTest().poll();
    await settle();
    assert.deepEqual(calls, ['/shopping/versions'], 'das eigene Werk loest kein Nachladen aus');

    // Jemand anderes: die Nummer steigt ueber die Quittung hinaus.
    versions = [{ list_id: 1, version: 7 }];
    calls.length = 0;
    await __test.getLiveFeedForTest().poll();
    await settle();
    assert.ok(calls.includes('/shopping/1/items'), 'eine fremde Bewegung laedt die aktive Liste nach');

    const first = __test.getLiveFeedForTest();
    __test.wireLiveUpdates(makeNullContainer(), route.signal);
    assert.notEqual(__test.getLiveFeedForTest(), first, 'der naechste Aufbau derselben Seite hat seinen eigenen Feed');
    await settle(); // die erste Abfrage des NEUEN Feeds ist durch
    calls.length = 0;
    await first.poll();
    assert.deepEqual(calls, [], 'der Feed des vorigen Aufbaus fragt nicht mehr');

    route.abort();
    assert.equal(__test.getLiveFeedForTest(), null, 'die Seite verlassen beendet den Feed');
  } finally {
    // Der Takt hinge sonst am Prozess, wenn eine Zusicherung oben scheitert -
    // die Suite endete dann nie.
    route.abort();
    __test.abortLiveUpdatesForTest();
    delete globalThis.__apiStub;
  }
});
// --------------------------------------------------------------------------
// Autocomplete-Vorschlag uebernehmen (#1103)
//
// GET /shopping/suggestions liefert seit #1103 { name, category, quantity }
// je Vorschlag, nicht mehr nur einen Namen (Companion-Fix zu #1103: "Kategorie
// reist mit"). Ein Nutzer meldete "[object Object]" im Namensfeld - genau das
// Ergebnis von `esc(einemObjekt)` -, weil dieser Uebernahme-Pfad nie eine
// eigene Pruefung hatte: nur die Server-Seite der Route war getestet, die
// Client-Seite (wireAutocomplete) rief weiterhin `esc(s)`/`.dataset.value`
// auf einem Objekt auf.
// --------------------------------------------------------------------------

/** Minimaler Eingabefeld-Doppelgaenger: nur die eine Eigenschaft, die
 *  applyAutocompleteSuggestion() anfasst, und sein `dataset`. */
function fakeInput(initial = '') {
  // `dataset` wie am echten Feld: die Wahl merkt dort, ob sie eine abgehakte
  // Zeile dieser Liste meint (#1816).
  return { value: initial, dataset: {} };
}

/** Minimaler <select>-Doppelgaenger mit einer festen Options-Liste. */
function fakeSelect(optionValues, initial = optionValues[0] ?? '') {
  return { value: initial, options: optionValues.map((v) => ({ value: v })) };
}

function fakeFormContainer({ name, qty, cat }) {
  const els = {
    '#item-name-input': name,
    '#item-qty-input': qty,
    '#item-cat-select': cat,
  };
  return { querySelector: (sel) => els[sel] ?? null };
}

test('applyAutocompleteSuggestion: übernimmt Name, Kategorie und Menge aus dem Vorschlagsobjekt', () => {
  const name = fakeInput('');
  const qty  = fakeInput('');
  const cat  = fakeSelect(['Obst & Gemüse', 'Backwaren', 'Sonstiges'], 'Sonstiges');
  const container = fakeFormContainer({ name, qty, cat });

  const el = { dataset: { name: 'Bananen', category: 'Obst & Gemüse', quantity: '1 Bund' } };
  __test.applyAutocompleteSuggestion(container, el);

  assert.equal(name.value, 'Bananen', 'der Name darf nie das Objekt selbst als String zeigen ("[object Object]")');
  assert.equal(cat.value, 'Obst & Gemüse');
  assert.equal(qty.value, '1 Bund');
});

test('applyAutocompleteSuggestion: eine nicht mehr vorhandene Kategorie überschreibt das Feld nicht', () => {
  const name = fakeInput('');
  const qty  = fakeInput('');
  const cat  = fakeSelect(['Obst & Gemüse', 'Backwaren'], 'Backwaren');
  const container = fakeFormContainer({ name, qty, cat });

  // "Getränke" existiert in dieser Auswahl nicht (umbenannt/gelöscht seit dem
  // letzten Einkauf) - das Feld muss auf seinem bisherigen Wert bleiben.
  const el = { dataset: { name: 'Wasser', category: 'Getränke', quantity: '' } };
  __test.applyAutocompleteSuggestion(container, el);

  assert.equal(name.value, 'Wasser');
  assert.equal(cat.value, 'Backwaren', 'eine unbekannte Kategorie darf das Feld nicht auf einen ungültigen Wert setzen');
  assert.equal(qty.value, '', 'eine leere Menge überschreibt das Feld nicht mit einem leeren String');
});

test('shopping.js: der Vorschlags-Renderer zeigt s.name, nicht das ganze Vorschlagsobjekt', () => {
  // Ergaenzende Textprobe (Verhaltenstest oben deckt die eigentliche Logik ab):
  // haelt fest, dass der Renderer nie wieder auf ein bares `s` zurueckfaellt.
  const source = pageSource('shopping');
  assert.match(source, /data-name="\$\{s\.name\}"/,
    'Der Vorschlags-Eintrag muss s.name rendern, nicht das ganze Vorschlagsobjekt.');
  assert.doesNotMatch(source, /data-name="\$\{s\}"|<span>\$\{s\}<\/span>/,
    'Ein Vorschlagsobjekt darf nie als Ganzes gebunden werden - das ergibt "[object Object]".');
});

// --------------------------------------------------------------------------
// Quick-Add: die Kategorie faellt nach dem Anlegen auf den Standard zurueck
//
// Gemeldet 2026-09-11: nach dem Waehlen eines Autocomplete-Vorschlags
// ("Milch", Kategorie Milchprodukte) blieb die Kategorie-Auswahl auf
// "Milchprodukte" stehen - ein danach eingetippter, unverwandter Artikel
// ("Toast") landete dort statt in Sonstiges (#548). Name/Menge wurden nach
// dem Anlegen schon zurueckgesetzt, die Kategorie nicht.
//
// VERHALTENSTEST statt Textprobe (Review #1165): die fruehere Probe suchte nur
// die Zuweisung im Submit-Block und blieb gruen, wenn der Zweig tot war
// (`if (false && ...)`). Der Rueckfall ist dafuer eine eigene, exportierte
// Funktion geworden; die Textprobe unten prueft nur noch, dass der
// Submit-Handler sie wirklich aufruft.
// --------------------------------------------------------------------------
test('resetQuickAddCategory: setzt die Auswahl auf den Standard zurueck', () => {
  const cat = fakeSelect(['Obst & Gemüse', 'Milchprodukte', 'Sonstiges'], 'Milchprodukte');
  __test.resetQuickAddCategory(cat);
  assert.equal(cat.value, 'Sonstiges',
    'nach dem Anlegen muss die Auswahl auf DEFAULT_CATEGORY_NAME zurueckfallen, ' +
    'sonst bleibt eine per Vorschlag oder von Hand gewaehlte Kategorie fuer den naechsten Artikel stehen.');
});

test('resetQuickAddCategory: ohne "Sonstiges" in den Optionen bleibt die Auswahl stehen', () => {
  // Ein Haushalt kann die Sammelkategorie umbenannt oder geloescht haben -
  // dann darf das <select> keinen Wert bekommen, den es gar nicht anbietet.
  const cat = fakeSelect(['Obst & Gemüse', 'Backwaren'], 'Backwaren');
  __test.resetQuickAddCategory(cat);
  assert.equal(cat.value, 'Backwaren');
});

test('wireQuickAdd: der Submit-Handler ruft den Kategorie-Rueckfall wirklich auf', () => {
  // Erreichbarkeits-Probe zum Verhaltenstest oben: die Funktion kann korrekt
  // sein und trotzdem nie laufen, wenn der Aufruf aus dem Handler faellt.
  const source = pageSource('shopping');
  const submitBlock = source.slice(
    source.indexOf("form.addEventListener('submit'"),
    source.indexOf("form.addEventListener('submit'") + 2500,
  );
  assert.match(submitBlock, /nameInput\.value = '';/);
  assert.match(submitBlock, /resetQuickAddCategory\(catSelect\);/,
    'der Submit-Handler muss resetQuickAddCategory(catSelect) aufrufen.');
});

// Desktop-Kopf auf dem Referenzmass (Critique 2026-09-26, R1-Folge): seit die
// Listenleiste im __center-Slot des Kuechenkopfs steht, bestimmt ihr hoechstes
// Kind die Zeile. Der Neu-Knopf mit 48px machte den Einkaufskopf 4px hoeher
// als Essensplan, Rezepte, Vorrat und Dokumente (73 statt 69px). Am Desktop
// baut er nicht hoeher als die Kapseln daneben; mobil bleibt die Touch-Hoehe.
test('der Neu-Knopf der Listenleiste baut am Desktop nicht hoeher als die Kapseln', async () => {
  const { eachRule } = await import('./css-rules.js');
  const css = readFileSync(new URL('../public/styles/shopping.css', import.meta.url), 'utf8');
  const rules = [...eachRule(css)];
  const minHeight = (rule) => rule?.body.match(/min-height:\s*([^;]+);/)?.[1].trim();
  const tab = rules.find((r) => r.selector.trim() === '.list-tab' && r.at.length === 0);
  assert.ok(minHeight(tab), '.list-tab nennt keine Mindesthoehe - der Test liest shopping.css nicht mehr');
  const desktop = rules.filter((r) => r.selector.trim() === '.list-tab__new'
    && r.at.some((a) => /min-width:\s*1024px/.test(a)) && minHeight(r));
  assert.ok(desktop.length >= 1, 'am Desktop (min-width: 1024px) setzt keine Regel die Hoehe des Neu-Knopfs');
  // Je Bedingung dieselbe Hoehe wie die Kapsel: ab 1024px die Basis der Kapsel,
  // am Zeiger (R22, D8: `and (hover: hover)`) beide auf --target-md.
  for (const r of desktop) {
    const twin = rules.find((t) => t.selector.trim() === '.list-tab' && t.at.join() === r.at.join() && minHeight(t));
    assert.equal(minHeight(r), minHeight(twin ?? tab), `Neu-Knopf und Kapsel bauen unter ${r.at.join(' ')} gleich hoch`);
  }
  const base = rules.find((r) => r.selector.trim() === '.list-tab__new' && r.at.length === 0);
  assert.equal(minHeight(base), 'var(--target-lg)', 'mobil bleibt der Neu-Knopf auf der Touch-Hoehe');
});

// Zwei Spalten am Desktop (Re-Critique 2026-09-27, A4 P1 / R10 L4). Gemessen
// bei 1440x900: die Liste stand auf 252-972, rechts 436px leer, 1576px
// Scrollhoehe. Ab 60rem EINKAUFSFLAECHE (nicht Viewport) stehen die
// Kategorien in zwei Spalten. Das Lesemass der Kategorie bleibt die Variable,
// die hier auf die Spalte zeigt; die Eingabezeile endet mit der ersten Spalte.
//
// DICHT OHNE NATIVES MASONRY (R11 H5): die Basis war ein Grid mit zwei
// Spalten, und Chrome/Firefox liessen unter einer kurzen Kategorie die Luft
// ihrer Zeile stehen (208px, 1440x900). Jetzt packt Multicol auf einer Huelle
// ohne feste Hoehe; Masonry bleibt der Fortschritt hinter @supports.
test('ab 60rem Einkaufsflaeche stehen die Kategorien dicht gepackt in zwei Spalten', async () => {
  const { eachRule } = await import('./css-rules.js');
  const css = readFileSync(new URL('../public/styles/shopping.css', import.meta.url), 'utf8');
  const js = pageSource('shopping');
  const rules = [...eachRule(css)];
  const root = rules.find((r) => r.selector.trim() === '.shopping-page' && /container:\s*shopping-surface\s*\/\s*inline-size/.test(r.body));
  assert.ok(root, 'die Seite ist der Container shopping-surface - die Abfrage misst die Seite, nicht den Viewport');
  const QUERY = /^@container shopping-surface \(min-width: 60rem\)$/;
  const inQuery = (r) => r.at.some((a) => QUERY.test(a));
  const plain = (r) => inQuery(r) && r.at.length === 1;
  const find = (sel, pred = plain) => rules.find((r) => pred(r) && r.selector.trim() === sel);

  // Die Huelle steht im Markup UM die Gruppen - der Scroller selbst hat eine
  // feste Hoehe, und Multicol liefe dort seitlich statt nach unten weiter.
  // Die Zeilen darin baut der erste Aufbau als Platzhalter (utils/row-fill.js).
  assert.match(js, /draw\(listEl, html`<div class="items-lanes">\$\{renderItems\(filledRows\(fill, listEl\.ownerDocument\)\)\}<\/div>/);
  const narrow = rules.find((r) => r.at.length === 0 && r.selector.trim() === '.items-lanes');
  assert.match(narrow?.body ?? '', /display:\s*contents/, 'schmal aendert die Huelle nichts');

  assert.match(find('.shopping-page .items-list')?.body ?? '', /--page-measure:\s*100%/, 'die Kategorie kappt auf ihre Spalte, ueber dieselbe Variable');
  const lanes = find('.shopping-page .items-lanes')?.body ?? '';
  assert.match(lanes, /columns:\s*2/, 'die Basis packt ohne Masonry: zwei Spalten im Fluss');
  assert.match(lanes, /column-gap:\s*var\(--space-5\)/);
  assert.doesNotMatch(lanes, /grid-template-columns/, 'kein Raster als Basis - dort bliebe Luft unter kurzen Kategorien');
  assert.match(find('.shopping-page .items-lanes > .list-group')?.body ?? '', /break-inside:\s*avoid/, 'eine Kategorie bricht nie ueber zwei Spalten');

  for (const [cond, decl] of [['grid-template-rows: masonry', /grid-template-rows:\s*masonry/], ['display: grid-lanes', /display:\s*grid-lanes/]]) {
    const enh = find('.shopping-page .items-lanes', (r) => inQuery(r) && r.at.some((a) => a === `@supports (${cond})`));
    assert.ok(enh, `natives Masonry (${cond}) nur hinter @supports`);
    assert.match(enh.body, decl);
    assert.match(enh.body, /columns:\s*auto/, 'mit Masonry faellt Multicol weg');
    assert.match(enh.body, /grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  }
  const quick = find('.shopping-page .quick-add');
  assert.match(quick?.body ?? '', /max-width:\s*calc\(\(100% - var\(--space-5\)\) \/ 2\)/,
    'die Eingabezeile endet mit der ersten Spalte (Spaltenluecke = column-gap)');
});

// Re-Critique 2026-09-28 (P7 / A4 P2-5): der Wisch-Chevron ">" an jeder
// Einkaufszeile sagt in iOS "tippe fuer Detail" - hier hiess er "wische", und
// Tippen hakt ab. Die Geste lehrt der vorhandene Nudge (swipe-row--hint); der
// Chevron und seine Polster-Reserve fallen in der Einkaufsliste weg.
test('Einkauf: kein Wisch-Chevron an der Zeile, keine Reserve dafuer', async () => {
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readFileSync(new URL('../public/styles/shopping.css', import.meta.url), 'utf8'))];
  const off = rules.find((r) => r.selector.trim() === '.swipe-row:has(> .shopping-item)::after' && !r.at.length);
  assert.match(off?.body ?? '', /content:\s*none/, 'der Chevron der geteilten Zeile faellt in der Einkaufsliste weg');
  const reserve = rules.filter((r) => r.selector.trim() === '.shopping-item' && r.at.some((a) => /hover:\s*none/.test(a))
    && /padding-inline-end:\s*calc\(var\(--space-2\) \+ var\(--space-3\) \+ var\(--space-2\)\)/.test(r.body));
  assert.deepEqual(reserve.map((r) => r.at.join(' ')), [], 'die Reserve fuer den Pfeil ist mit ihm gegangen');
});

// Re-Critique 2026-09-28 (P7 / A4 P2-4): am Zeiger standen zwei violette "+"
// fuer dieselbe Absicht - das "+" bleibt der Pille. R24 (Critique
// G3-Einkauf-P3-1): der Absender war danach eine nackte Return-Glyphe, die nur
// versteht, wer Enter schon kennt; jetzt ein ruhiger Knopf mit Wort.
test('Einkauf: EIN Plus - der Absender des Schnellfelds ist ein ruhiger Knopf mit Wort', async () => {
  const src = pageSource('shopping');
  const btn = /<button class="([^"]*quick-add__btn[^"]*)" type="submit">([^<]*)<\/button>/.exec(src);
  assert.ok(btn, 'der Absender bleibt ein echter Submit-Knopf');
  assert.match(btn[1], /\bbtn--secondary\b/, 'sekundaer, keine zweite gefuellte Stimme');
  assert.match(btn[1], /\bbtn--sm\b/, 'in der kleinen Knopfgroesse der Zeile');
  assert.match(btn[2], /t\('common\.add'\)/, 'mit dem Wort "Hinzufuegen"');
  assert.doesNotMatch(btn[0], /data-lucide="(?:plus|corner-down-left)"/, 'kein Plus und keine nackte Glyphe');
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readFileSync(new URL('../public/styles/shopping.css', import.meta.url), 'utf8'))];
  const rule = rules.find((r) => r.selector.trim() === '.quick-add .quick-add__btn' && !r.at.length);
  assert.ok(rule, 'die Regel des Absenders fehlt');
  assert.doesNotMatch(rule.body, /background|border-radius|width/, 'die Haut kommt vom Knopf-Baustein');
  // Am Zeiger stehen die Felder in der Hoehe der Shell (40px), nicht 50.
  const zeiger = rules.find((r) => r.selector.trim() === '.quick-add__form' && r.at.some((at) => /hover:\s*hover/.test(at)));
  assert.match(zeiger?.body ?? '', /--quick-add-height:\s*var\(--target-md\)/);
});

// R24 S14: am Finger stand das Namensfeld 50px hoch neben 48px Menge, Kategorie
// und "Hinzufuegen", am Zeiger 41,5 neben 40 - die Felder trugen ihr Polster
// auf die Mindesthoehe obendrauf. Die Zeile nennt ihre Hoehe EINMAL.
test('Einkauf: Schnellfeld - Felder und Absender stehen in EINER Hoehe', async () => {
  const { eachRule } = await import('./css-rules.js');
  const rules = [...eachRule(readFileSync(new URL('../public/styles/shopping.css', import.meta.url), 'utf8'))];
  const base = (sel) => rules.filter((r) => r.selector.trim() === sel && !r.at.length).map((r) => r.body).join('\n');
  assert.match(base('.quick-add__form'), /--quick-add-height:\s*var\(--target-base\)/, 'am Finger die Zielgroesse der Geraetewelt');
  for (const sel of ['.quick-add__input', '.quick-add__qty', '.quick-add__cat']) {
    assert.match(base(sel), /min-height:\s*var\(--quick-add-height\)/, `${sel}: die Hoehe der Zeile`);
    assert.match(base(sel), /padding-block:\s*0/, `${sel}: kein Polster obendrauf`);
  }
  assert.match(base('.quick-add .quick-add__btn'), /min-height:\s*var\(--quick-add-height\)/, 'der Knopf nimmt dieselbe Hoehe');
  const fremd = rules.filter((r) => /quick-add__(?:input|qty|cat|btn)\b/.test(r.selector) && /(?:min-)?height:\s*var\(--target-/.test(r.body));
  assert.deepEqual(fremd.map((r) => `${r.at.join(' ')} ${r.selector.trim()}`), [], 'keine zweite Hoehe neben der Zeile');
});

// Re-Critique 2026-09-28 (P11 / A4 P2-8): eine neu gezeichnete Einkaufsliste
// liess den abgehakten Artikel ans Gruppenende SPRINGEN. FLIP haelt die Lage
// vor dem Neubau fest und laesst jede bewegte Zeile gleiten - wiedererkannt am
// Schluessel, weil der Neubau neue Knoten baut.
function flipRow(key, top) {
  const calls = [];
  return {
    calls,
    getAttribute: (a) => (a === 'data-swipe-id' ? key : null),
    getBoundingClientRect: () => ({ left: 0, top }),
    animate: (frames, opts) => { calls.push({ frames, opts }); return {}; },
  };
}
const flipRoot = (rows) => ({ querySelectorAll: () => rows });

test('FLIP: nur bewegte, wiedererkannte Zeilen gleiten - von der alten Lage in die neue, per transform', async () => {
  const { flipSnapshot, flipPlay } = await import('../public/utils/flip.js');
  const prevMM = window.matchMedia;
  window.matchMedia = () => ({ matches: false });
  try {
    const before = flipSnapshot(flipRoot([flipRow('1', 0), flipRow('2', 50), flipRow('3', 100)]), '.swipe-row', 'data-swipe-id');
    assert.deepEqual([...before.keys()], ['1', '2', '3']);
    // Nach dem Neubau: 1 wandert ans Ende, 2 und 3 ruecken auf, 4 ist neu.
    const a = flipRow('2', 0); const b = flipRow('3', 50); const c = flipRow('1', 100); const d = flipRow('4', 150);
    const moved = flipPlay(flipRoot([a, b, c, d]), '.swipe-row', 'data-swipe-id', before, { duration: 200, easing: 'ease-out' });
    assert.equal(moved, 3);
    assert.deepEqual(c.calls[0].frames, [{ transform: 'translate(0px, -100px)' }, { transform: 'none' }], 'von oben ans Ende gleiten');
    assert.deepEqual(a.calls[0].frames[0], { transform: 'translate(0px, 50px)' });
    assert.equal(d.calls.length, 0, 'eine neue Zeile hat keine alte Lage');
    assert.deepEqual(c.calls[0].opts, { duration: 200, easing: 'ease-out' });
  } finally {
    window.matchMedia = prevMM;
  }
});

test('FLIP: reduzierte Bewegung und eine unbewegte Liste spielen nichts', async () => {
  const { flipSnapshot, flipPlay } = await import('../public/utils/flip.js');
  const prevMM = window.matchMedia;
  try {
    window.matchMedia = () => ({ matches: false });
    const still = flipRow('1', 10);
    const before = flipSnapshot(flipRoot([flipRow('1', 10)]), '.swipe-row', 'data-swipe-id');
    assert.equal(flipPlay(flipRoot([still]), '.swipe-row', 'data-swipe-id', before, { duration: 1, easing: 'x' }), 0);
    window.matchMedia = () => ({ matches: true });
    const moved = flipRow('1', 90);
    assert.equal(flipPlay(flipRoot([moved]), '.swipe-row', 'data-swipe-id', before, { duration: 1, easing: 'x' }), 0);
    assert.equal(moved.calls.length, 0, 'reduzierte Bewegung springt wie bisher');
  } finally {
    window.matchMedia = prevMM;
  }
});

test('FLIP ist im Neubau der Einkaufsliste verdrahtet: messen vor mountItems, spielen danach', () => {
  const src = pageSource('shopping');
  const body = src.slice(src.indexOf('function updateItemsList(container) {'), src.indexOf('function updateItemsList(container) {') + 900);
  const snap = body.indexOf("flipSnapshot(listEl, '.swipe-row[data-swipe-id]', 'data-swipe-id')");
  const mount = body.indexOf('mountItems(listEl, container)');
  const play = body.indexOf("flipPlay(listEl, '.swipe-row[data-swipe-id]', 'data-swipe-id', before)");
  assert.ok(snap > -1 && mount > -1 && play > -1, 'Messen, Neubau und Abspielen stehen im Neubau');
  assert.ok(snap < mount && mount < play, 'erst messen, dann neu bauen, dann abspielen');
});

// R20 (Re-Critique 2026-10-17 a2 P2-6): die Kapseln der Abhak-Pille massen
// 28px in der Daumenzone. Am Finger reicht ein unsichtbarer Saum auf
// --target-base, ohne die Pille (und --bulk-pill-safe-zone) zu vergroessern.
test('R20: die Kapseln der Sammel-Pille haben am Finger eine 48px-Trefferflaeche', async () => {
  const { eachRule } = await import('./css-rules.js');
  const css = readFileSync(new URL('../public/styles/layout.css', import.meta.url), 'utf8');
  const coarse = [...eachRule(css)].filter((r) => r.at.some((a) => /pointer:\s*coarse/.test(a)));
  const after = coarse.find((r) => r.selector.split(',').some((s) => s.trim() === '.list-bulkbar__action::after'));
  assert.ok(after, 'ein Saum fuer die Kapsel der Pille');
  assert.match(after.body, /inset-block:\s*calc\(\(100% - var\(--target-base\)\) \/ 2\)/, 'senkrecht auf --target-base');
  const host = coarse.find((r) => r.selector.split(',').some((s) => s.trim() === '.list-bulkbar__action') && /position:\s*relative/.test(r.body));
  assert.ok(host, 'die Kapsel ist der Bezug des Saums');
});

// --------------------------------------------------------------------------
// R22 (Critique a2 P2 "lange Listen", D22): eine Zeile baut nur, was man
// sieht, und die Zeichen kommen in Sicht-Reihenfolge.
// --------------------------------------------------------------------------

const { expandSwipeReveals, deferredRevealHtml, wireSwipeRows, maybeShowSwipeHint } = await import('../public/utils/swipe-row.js');

test('R22 D22: Mehr-Menue und Aufdeck-Flaechen einer Einkaufszeile entstehen erst bei Bedarf', () => {
  resetShoppingState();
  const html = markupOf(__test.renderItem({ id: 9, name: 'Milch', quantity: '1', category: 'Sonstiges', is_checked: 0, tags: [] }));
  const outside = html.replace(/<template[\s\S]*?<\/template>/g, '');
  assert.match(html, /role="menu"><template data-popover-entries>[\s\S]*data-action="item-details"[\s\S]*data-action="delete-item"/,
    'die Eintraege des Mehr-Menues stehen im Baum');
  assert.equal((html.match(/class="swipe-reveal [^"]*" aria-hidden="true"><template data-swipe-reveal>/g) ?? []).length, 2,
    'die Aufdeck-Flaechen tragen ihren Inhalt im Baum');
  assert.doesNotMatch(outside, /popover-menu__item|data-lucide="(?:trash-2|pencil)"/, 'ausserhalb der Templates steht noch ein Eintrag');
  assert.equal((outside.match(/data-lucide=/g) ?? []).length, 3, 'Haken, Mehr-Knopf und Griff - mehr Zeichen braucht die Zeile nicht');
});

/** Zeile mit zwei aufgeschobenen Flaechen; zeichnet mit, was eingehaengt wird. */
function deferredRow() {
  const listeners = {};
  const swapped = [];
  const flaeche = (name) => {
    const host = { name };
    host.tpl = { parentElement: host, content: { of: name }, replaceWith(node) { swapped.push(node.of); host.tpl = null; } };
    return host;
  };
  const flaechen = [flaeche('done'), flaeche('delete')];
  const row = {
    classList: { add() {}, remove() {} },
    addEventListener(type, handler) { (listeners[type] ??= []).push(handler); },
    querySelector: (sel) => (sel === '.shopping-item' ? { style: {} } : null),
    querySelectorAll: (sel) => (sel === ':scope > .swipe-reveal > template[data-swipe-reveal]' ? flaechen.map((f) => f.tpl).filter(Boolean) : []),
  };
  return { row, swapped, fire: (type, e) => listeners[type]?.forEach((h) => h(e)) };
}

test('R22 D22: der Inhalt der Aufdeck-Flaechen entsteht mit der Beruehrung, nicht mit der Zeile', () => {
  assert.equal(deferredRevealHtml('<i data-lucide="check"></i>'), '<template data-swipe-reveal><i data-lucide="check"></i></template>');
  const icons = [];
  global.window.lucide = { createIcons: ({ el }) => icons.push(el.name) };
  const doc = global.document.getElementById;
  try {
    const z = deferredRow();
    wireSwipeRows({ querySelectorAll: () => [z.row] }, { card: '.shopping-item', leading: { reveal: '.swipe-reveal--done', run() {} } });
    assert.deepEqual(z.swapped, [], 'das Verdrahten haengt nichts ein');
    z.fire('touchstart', { target: {}, touches: [{ clientX: 10, clientY: 10 }] });
    assert.deepEqual(z.swapped, ['done', 'delete'], 'die Beruehrung haengt beide Flaechen ein');
    assert.deepEqual(icons, ['done', 'delete'], 'und zeichnet ihre Zeichen');
    expandSwipeReveals(z.row);
    assert.equal(z.swapped.length, 2, 'ein zweites Mal baut nichts nach');
  } finally {
    delete global.window.lucide;
    global.document.getElementById = doc;
  }
});

test('R22 D22: die Zeichen der Einkaufsliste kommen in Sicht-Reihenfolge, nicht alle im Frame des Wechsels', () => {
  const calls = [];
  globalThis.__iconStub = (listEl, opts) => calls.push([listEl, opts]);
  try {
    const listEl = { id: 'items-list' };
    __test.drawItemIcons(listEl);
    assert.deepEqual(calls, [[listEl, { rowSelector: '.swipe-row', rowsNow: __test.ICON_ROWS_NOW }]],
      'die Liste zeichnet ueber den geteilten Baustein, je Zeile');
    const src = pageSource('shopping');
    const fn = src.match(/function updateItemsList\(container\) \{[\s\S]*?\n\}/)[0];
    assert.match(fn, /drawItemIcons\(listEl\);/);
    assert.doesNotMatch(fn, /createIcons\(\{ el: listEl \}\)/, 'alle Zeichen im Frame des Wechsels');
  } finally {
    delete globalThis.__iconStub;
  }
});

test('R22 D22: der Wisch-Hinweis liest den Viewport per Medienabfrage und zeigt seine Flaeche', () => {
  // `innerWidth` zwingt mitten im Aufbau ein Layout nach (gemessen 11 ms bei
  // 1x CPU); die Medienabfrage liest nur den Viewport.
  let gelesen = 0;
  Object.defineProperty(global.window, 'innerWidth', { configurable: true, get() { gelesen += 1; return 390; } });
  const location0 = global.location;
  global.location = { pathname: '/r22-hinweis' };
  const icons = [];
  global.window.lucide = { createIcons: ({ el }) => icons.push(el.name) };
  try {
    const z = deferredRow();
    z.row.addEventListener = () => {};
    maybeShowSwipeHint({ querySelector: (sel) => (sel === '.swipe-row' ? z.row : null) });
    assert.equal(gelesen, 0, 'innerWidth erzwingt ein Layout im Aufbau');
    assert.deepEqual(z.swapped, ['done', 'delete'], 'der Hinweis zeigt die Flaeche mit Inhalt');
  } finally {
    delete global.window.innerWidth;
    delete global.window.lucide;
    global.location = location0;
  }
});

// --------------------------------------------------------
// Preisschätzung und Summenzeile (#1003)
// --------------------------------------------------------
/** Zustand als lose Struktur: die Tests setzen Artikel mit nur den Feldern, die sie brauchen. */
const summaryState = /** @type {any} */ (__test.state);
/**
 * Ein Wert der Summenzeile: sichtbar (`aria-hidden`) und gesprochen (`.sr-only`)
 * stehen getrennt, damit "~" nicht als "Tilde" vorgelesen wird.
 */
function makeSummaryValue() {
  const shown = { textContent: '' };
  const spoken = { textContent: '' };
  return {
    shown,
    spoken,
    get textContent() { return shown.textContent; },
    /** @param {string} sel */
    querySelector(sel) {
      if (sel === '.shopping-price-summary__shown') return shown;
      if (sel === '.sr-only') return spoken;
      return null;
    },
  };
}
/** @returns {any} ein Attrappen-Container, der nur die Summenzeile kennt */
function makeSummaryContainer() {
  const pendingEl = makeSummaryValue();
  const purchasedEl = makeSummaryValue();
  const totalEl = makeSummaryValue();
  const summaryRoot = {
    hidden: false,
    /** @param {string} sel */
    querySelector(sel) {
      if (sel === '[data-summary="pending"]') return pendingEl;
      if (sel === '[data-summary="purchased"]') return purchasedEl;
      if (sel === '[data-summary="total"]') return totalEl;
      return null;
    },
  };
  return {
    pendingEl,
    purchasedEl,
    totalEl,
    summaryRoot,
    /** @param {string} sel */
    querySelector(sel) {
      if (sel === '#shopping-price-summary') return summaryRoot;
      return null;
    },
  };
}

test('#1003: Summenzeile bleibt ausgeblendet (hidden), solange kein Artikel einen Preis oder Schätzpreis hat', () => {
  resetShoppingState();
  const c = makeSummaryContainer();

  // Liste ohne Artikel
  summaryState.items = [];
  __test.renderShoppingSummary(c);
  assert.equal(c.summaryRoot.hidden, true, 'ohne Artikel bleibt die Summenzeile verborgen');

  // Artikel ohne Preis und ohne Schätzpreis
  summaryState.items = [
    { id: 1, name: 'Brot', quantity: '1', price_cents: null, estimated_price_cents: null },
    { id: 2, name: 'Milch', quantity: '2', price_cents: null, estimated_price_cents: null },
  ];
  __test.renderShoppingSummary(c);
  assert.equal(c.summaryRoot.hidden, true, 'ohne Preise bleibt die Summenzeile verborgen');

  // Artikel mit Preis oder Schätzpreis
  summaryState.items[0].price_cents = 250;
  __test.renderShoppingSummary(c);
  assert.equal(c.summaryRoot.hidden, false, 'mit Preis wird die Summenzeile sichtbar');
});

test('#1003: Summen wandern beim Abhaken/Wiedereröffnen zwischen Ausstehend und Gekauft', () => {
  resetShoppingState();
  const c = makeSummaryContainer();

  summaryState.items = [
    { id: 10, name: 'Kaffee', quantity: '1', price_cents: 600, is_checked: 0 },
    { id: 11, name: 'Tee', quantity: '1', price_cents: 400, is_checked: 0 },
  ];

  // Beide offen
  __test.renderShoppingSummary(c);
  assert.equal(c.summaryRoot.hidden, false);
  assert.match(c.pendingEl.textContent, /10[,.]00/);
  assert.match(c.purchasedEl.textContent, /0[,.]00/);
  assert.match(c.totalEl.textContent, /10[,.]00/);

  // Kaffee abgehakt (über checkedOf / intents mit value = 1)
  __test.intents.set(10, { value: 1 });
  __test.renderShoppingSummary(c);
  assert.match(c.pendingEl.textContent, /4[,.]00/);
  assert.match(c.purchasedEl.textContent, /6[,.]00/);
  assert.match(c.totalEl.textContent, /10[,.]00/);

  // Kaffee wieder geöffnet
  __test.intents.delete(10);
  __test.renderShoppingSummary(c);
  assert.match(c.pendingEl.textContent, /10[,.]00/);
  assert.match(c.purchasedEl.textContent, /0[,.]00/);
  assert.match(c.totalEl.textContent, /10[,.]00/);
});

test('#1003: Eingetippter Preis sticht den Schätzpreis', () => {
  resetShoppingState();
  const g = /** @type {any} */ (globalThis);
  g.__tDict = {
    ...(g.__tDict || {}),
    'shopping.estimatedPrice': '~ {{price}}',
    'shopping.estimatedPriceAria': 'about {{price}}',
  };
  const itemBoth = { id: 20, name: 'Butter', price_cents: 299, estimated_price_cents: 199 };
  assert.equal(__test.itemPriceCents(itemBoth), 299, 'der tatsächliche Preis hat immer Vorrang');

  const metaHtml = markupOf(__test.renderItemDetailsMeta(itemBoth));
  assert.doesNotMatch(metaHtml, /shopping-item__price--estimated/, 'keine Schätzpreis-Klasse, wenn ein echter Preis existiert');
  assert.doesNotMatch(metaHtml, /~/, 'kein Tilde-Symbol, wenn ein echter Preis existiert');

  const itemEstOnly = { id: 21, name: 'Butter', price_cents: null, estimated_price_cents: 199 };
  assert.equal(__test.itemPriceCents(itemEstOnly), 199, 'fehlt der Preis, gilt der Schätzpreis');
  const metaEstHtml = markupOf(__test.renderItemDetailsMeta(itemEstOnly));
  assert.match(metaEstHtml, /shopping-item__price--estimated/, 'Schätzpreis-Klasse vorhanden');
  assert.match(metaEstHtml, /~/, 'Tilde-Präfix vorhanden');
});

test('#3295: a price of 0 cents is a known price and shows as 0.00 in the meta line', () => {
  resetShoppingState();
  const item = { id: 50, name: 'Probe', quantity: '1', price_cents: 0, estimated_price_cents: null };
  assert.equal(__test.itemPriceCents(item), 0, '0 is a price, not "no price"');
  const html = markupOf(__test.renderItemDetailsMeta(item));
  assert.match(html, /<span class="shopping-item__price">[^<]*0[,.]00[^<]*<\/span>/, 'the meta line shows the amount');
  assert.doesNotMatch(html, /shopping-item__price--estimated/, 'a stored 0 is not an estimate');
});

test('#3295: an estimated price of 0 cents shows as an estimate, not as nothing', () => {
  resetShoppingState();
  const g = /** @type {any} */ (globalThis);
  g.__tDict = {
    ...(g.__tDict || {}),
    'shopping.estimatedPrice': '~ {{price}}',
    'shopping.estimatedPriceAria': 'about {{price}}',
  };
  const item = { id: 51, name: 'Probe', quantity: '1', price_cents: null, estimated_price_cents: 0 };
  assert.equal(__test.itemPriceCents(item), 0, 'an estimate of 0 is kept');
  const html = markupOf(__test.renderItemDetailsMeta(item));
  assert.match(html, /shopping-item__price--estimated/, 'the estimate is shown');
});

test('#3295: a list of only free items shows the summary row with 0.00', () => {
  resetShoppingState();
  const c = makeSummaryContainer();
  c.summaryRoot.hidden = true;
  summaryState.items = [
    { id: 52, name: 'Probe', quantity: '1', price_cents: 0, estimated_price_cents: null, is_checked: 0 },
    { id: 53, name: 'Flyer', quantity: '1', price_cents: null, estimated_price_cents: 0, is_checked: 1 },
  ];
  __test.renderShoppingSummary(c);
  assert.equal(c.summaryRoot.hidden, false, 'known prices of 0 show the summary');
  assert.match(c.pendingEl.spoken.textContent, /0[,.]00/);
  // The cart holds an estimate of 0: the value is an estimate, not empty. (The
  // test translation does not fill in {{price}}, so only the prefix.)
  assert.match(c.purchasedEl.spoken.textContent, /^about /);
  assert.match(c.totalEl.spoken.textContent, /^about /);
});

test('#1003: Schätzpreis trägt kein aria-label auf einem rollenlosen span, der Screenreader liest den Wortlaut', () => {
  resetShoppingState();
  const g = /** @type {any} */ (globalThis);
  g.__tDict = {
    ...(g.__tDict || {}),
    'shopping.estimatedPrice': '~ {{price}}',
    'shopping.estimatedPriceAria': 'about {{price}}',
  };
  const html = markupOf(__test.renderItemDetailsMeta({ price_cents: null, estimated_price_cents: 199 }));
  // aria-label auf einem span ohne Rolle ist nach ARIA 1.2 verboten und wird
  // von VoiceOver/NVDA uebergangen: vorgelesen wuerde "Tilde 1,99".
  assert.doesNotMatch(html, /aria-label=/, 'kein aria-label an einem rollenlosen Element');
  assert.match(html, /<span aria-hidden="true">~ [^<]*<\/span>/, 'das sichtbare "~" ist dem Screenreader verborgen');
  assert.match(html, /<span class="sr-only">about [^<]*<\/span>/, 'gesprochen wird "about …"');
});

test('#1003: Jeder Summenwert, in dem eine Schätzung steckt, trägt "~" - auch "Im Einkaufswagen"', () => {
  resetShoppingState();
  const g = /** @type {any} */ (globalThis);
  g.__tDict = {
    ...(g.__tDict || {}),
    'shopping.estimatedPrice': '~ {{price}}',
    'shopping.estimatedPriceAria': 'about {{price}}',
  };
  const c = makeSummaryContainer();
  summaryState.items = [
    { id: 40, name: 'Kaffee', price_cents: 600, estimated_price_cents: null, is_checked: 0 },
    { id: 41, name: 'Tee', price_cents: null, estimated_price_cents: 400, is_checked: 1 },
  ];
  __test.renderShoppingSummary(c);
  // Offen ist nur ein getippter Preis: kein "~".
  assert.doesNotMatch(c.pendingEl.shown.textContent, /~/);
  assert.doesNotMatch(c.pendingEl.spoken.textContent, /about/);
  assert.match(c.pendingEl.spoken.textContent, /6[,.]00/);
  // Im Wagen liegt ein Schaetzpreis: der Wert ist eine Schaetzung. (Die
  // Test-Uebersetzung setzt {{price}} nicht ein, darum nur das Praefix.)
  assert.match(c.purchasedEl.shown.textContent, /^~ /);
  assert.match(c.purchasedEl.spoken.textContent, /^about /);
  // Die Summe enthaelt eine Schaetzung.
  assert.match(c.totalEl.shown.textContent, /^~ /);
  assert.match(c.totalEl.spoken.textContent, /^about /);
});

test('#1003: Die Summenzeile benennt alle drei Werte, auch die Summe', () => {
  const g = /** @type {any} */ (globalThis);
  g.__tDict = {
    ...(g.__tDict || {}),
    'shopping.summaryRemaining': 'To buy',
    'shopping.summaryPurchased': 'In cart',
    'shopping.summaryTotal': 'Total',
  };
  const html = markupOf(__test.renderShoppingSummaryShell());
  const labels = [...html.matchAll(/class="shopping-price-summary__label">([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(labels, ['To buy', 'In cart', 'Total'], 'die Summe traegt ihr Label, sonst steht eine unbenannte Zahl am Ende');
  assert.equal((html.match(/class="shopping-price-summary__shown" aria-hidden="true"/g) || []).length, 3);
  assert.equal((html.match(/class="sr-only"/g) || []).length, 3);
});

test('#1003: Keine Mengenmultiplikation - Zeilenpreis bleibt wie eingetippt', () => {
  resetShoppingState();
  const itemWithQty = { id: 30, name: 'Äpfel', quantity: '3 kg', price_cents: 500 };
  assert.equal(__test.itemPriceCents(itemWithQty), 500, 'itemPriceCents multipliziert nicht mit Menge');

  const metaHtml = markupOf(__test.renderItemDetailsMeta(itemWithQty));
  assert.match(metaHtml, /<span class="shopping-item__quantity">3 kg<\/span>/, 'Menge bleibt im Original erhalten');
  assert.match(metaHtml, /5[,.]00/, 'Preisanzeige entspricht dem Einzel-/Zeilenpreis ohne Multiplikation');
  assert.doesNotMatch(metaHtml, /15[,.]00/, 'keine 3x-Multiplikation im Markup');
});

// Einkauf PR 2 (Phase 4): shopping.css zieht von `legacy` nach `pages`. Die
// Kuerzung um die Kuechen-Leiste stand in kitchen-tabs.css (`legacy`) und gewann
// dort per Spezifitaet; in `pages` gewaenne `.shopping-page { height: 100% }`.
test('shopping.css steht ganz in `pages`, und unter der Kuechen-Leiste kuerzt die Seite aus EINER Quelle', () => {
  const css = sheet('shopping.css');
  assert.deepEqual(css.rules.filter((r) => r.layer !== 'pages').map((r) => r.selector.trim()), [],
    'jede Regel der Seite liegt in @layer pages');
  assert.ok(css.rules.length > 100, 'Vorbedingung: das Blatt ist gelesen');
  const page = elementOf('<main class="has-kitchen-tabs"><div class="shopping-page"></div></main>', '.shopping-page');
  for (const env of [PHONE, DESKTOP]) {
    assert.equal(css.value(page, 'height', { env }), `calc(100% - ${token('--kitchen-tabs-height')})`, `${env.viewport}px`);
    assert.equal(sheet('kitchen-tabs.css').value(page, 'height', { env }), null, 'kitchen-tabs.css nennt .shopping-page nicht mehr');
  }
});
