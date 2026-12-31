/**
 * Tests: Mengen-Stepper des Vorrats gegen eine ueberholende Auffrischung
 * Modul: /public/pages/pantry/
 *
 * WARUM ALS REIHENFOLGE-TEST: der Fehler ist nicht „es fehlt eine Wache",
 * sondern „die Auffrischung faellt MITTEN in das Entprell-Fenster". Eine
 * Textprobe auf `pendingQuantity` waere seit jeher gruen gewesen - die Map gab
 * es, sie wurde nach dem Laden nur nie wieder aufgetragen, und der Timer hielt
 * danach ein Objekt, das an keinem Bestand mehr haengt. Die Tests unten stellen
 * die Reihenfolge deshalb wirklich: erst der Schritt, dann die Antwort mit dem
 * ALTEN Stand, dann der PATCH.
 *
 * Ausführen: node --loader ./test/test-browser-loader.mjs --test test/test-pantry-ux.js
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { litDocument, mountedMarkup, nodesMarkup } from './lit-markup.js';
import { sheet, token, elementOf, PHONE, DESKTOP } from './css-cascade.js';

global.HTMLElement = class HTMLElement {};
global.customElements = { define() {}, get() { return undefined; } };

/** Generischer Knoten: genug fuer `rowEl`, das die Zeile wirklich neu baut.
 *  Attribute und eingesetztes HTML werden mitgeschrieben, damit die Produktzeile
 *  (#1448) an `aria-expanded`, `aria-controls` und ihrem Winkel pruefbar ist. */
function makeNode() {
  const attrs = new Map();
  const node = {
    style: {}, dataset: {}, children: [], html: '',
    className: '', textContent: '', type: '', hidden: false, disabled: false,
    isConnected: true,
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    removeAttribute(name) { attrs.delete(name); },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    appendChild(child) { node.children.push(child); return child; },
    append(...kids) { node.children.push(...kids); },
    prepend(...kids) { node.children.unshift(...kids); },
    replaceChildren() { node.children = []; },
    replaceWith() {},
    insertAdjacentHTML(_where, html) { node.html += html; },
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() {},
  };
  return node;
}

global.window = { matchMedia: () => ({ matches: false }), addEventListener() {}, yuvomi: {} };
// maybeShowSwipeHint() (utils/swipe-row.ts) liest den Pfad: seit R16 2b traegt
// auch die Vorratsliste den Wisch, also braucht das Mini-DOM eine Adresse.
global.location = { pathname: '/pantry' };
global.document = {
  // The page draws with lit-html (utils/lit-draw.ts): its nodes come from lit's document.
  createElement: (/** @type {string} */ tag) => litDocument.createElement(tag),
  createDocumentFragment: () => /** @type {any} */ (litDocument.createDocumentFragment()),
  importNode: (/** @type {any} */ node, /** @type {boolean} */ deep) => litDocument.importNode(node, deep),
  getElementById: () => null,
  querySelector: () => null,
  addEventListener() {},
  documentElement: { lang: 'de' },
  activeElement: null,
};

const { __test } = await import('../public/pages/pantry/index.ts');

/** Zeile mit genau den zwei Stellen, die `refreshRowQuantity` wirklich anfasst. */
function makeRow(step = 1) {
  const quantityEl = makeNode();
  const minus = makeNode();
  const stepper = makeNode();
  stepper.dataset.step = String(step);
  const row = makeNode();
  row.querySelector = (sel) => {
    if (sel === '.pantry-row__quantity') return quantityEl;
    if (sel === '[data-action="decrease"]') return minus;
    if (sel === '.pantry-stepper') return stepper;
    return null;
  };
  return { row, quantityEl, minus };
}

function rice(quantity, extra = {}) {
  return {
    id: 5, name: 'Reis', quantity, unit: 'pcs',
    min_quantity: null, expires_on: null, category: 'Sonstiges', location_id: null,
    ...extra,
  };
}

function resetPantry() {
  __test.intents.clear();
  __test.resetLoadOrderForTest();
  __test.state.items = [];
  __test.state.products = [];
  __test.state.locations = [];
  __test.state.categories = [];
  __test.state.filter = 'all';
  __test.state.query = '';
  __test.setContainerForTest(null);
  __test.setQuantityDebounceMsForTest(null);
  delete globalThis.__apiStub;
}

/** Wartet, bis der entprellte PATCH gefeuert und abgearbeitet ist. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 25));

test('ein Schritt ueberlebt eine Auffrischung mitten im Entprell-Fenster', async () => {
  resetPantry();
  __test.state.items = [rice(2)];
  __test.setQuantityDebounceMsForTest(5);

  let patched = null;
  globalThis.__apiStub = {
    // Der Schnappschuss dieser Auffrischung ist VOR dem Schritt entstanden.
    get: async () => ({ data: [rice(2)], locations: [], categories: [] }),
    patch: async (_path, body) => { patched = body; return { data: rice(body.quantity) }; },
  };

  const { row } = makeRow();
  __test.adjustQuantity(__test.state.items[0], +1, row);
  assert.equal(__test.quantityOf(__test.state.items[0]), 3, 'optimistisch erhoeht');

  // Die Auffrischung faellt in das Fenster - vor dem PATCH.
  await __test.loadPantry();
  assert.equal(__test.quantityOf(__test.state.items[0]), 3,
    'die alte Antwort darf den Schritt nicht zuruecknehmen');

  await settled();
  assert.deepEqual(patched, { quantity: 3 }, 'der Server bekommt den gewollten Wert');
});

test('die Antwort landet im NEUEN Artikelobjekt, nicht im abgehaengten', async () => {
  resetPantry();
  __test.state.items = [rice(2)];
  __test.setQuantityDebounceMsForTest(5);

  globalThis.__apiStub = {
    get: async () => ({ data: [rice(2)], locations: [], categories: [] }),
    // Der Server antwortet mit einer ANDEREN Menge als der optimistischen (er
    // darf normalisieren oder deckeln). Daran laesst sich ablesen, WO die
    // Antwort gelandet ist: bliebe es bei der 3, haette sie das abgehaengte
    // Objekt getroffen.
    patch: async () => ({ data: rice(2.5) }),
  };

  const { row } = makeRow();
  __test.adjustQuantity(__test.state.items[0], +1, row);
  await __test.loadPantry();   // tauscht `state.items` gegen neue Objekte aus
  await settled();

  assert.equal(__test.quantityOf(__test.state.items[0]), 2.5,
    'ohne frische Aufloesung schreibt die Antwort in ein Objekt, das an nichts mehr haengt');
});

test('die PATCH-Antwort ueberschreibt keine frisch geladenen Fremdfelder', async () => {
  // Die Route antwortet mit dem VOLLEN Datensatz, und der ist ein Schnappschuss
  // vom Zeitpunkt des Schreibvorgangs. Hat jemand anderes inzwischen den Namen
  // geaendert und eine Auffrischung das gebracht, machte ein `Object.assign`
  // daraus wieder den alten Stand (Codex-Befund P2 zu PR #1072).
  resetPantry();
  __test.state.items = [rice(2)];
  __test.setQuantityDebounceMsForTest(5);

  globalThis.__apiStub = {
    // Die Auffrischung bringt den neuen Namen.
    get: async () => ({ data: [rice(2, { name: 'Basmatireis' })], locations: [], categories: [] }),
    // Die PATCH-Antwort traegt den alten.
    patch: async (_p, body) => ({ data: rice(body.quantity, { name: 'Reis' }) }),
  };

  const { row } = makeRow();
  __test.adjustQuantity(__test.state.items[0], +1, row);
  await __test.loadPantry();
  assert.equal(__test.state.items[0].name, 'Basmatireis');
  await settled();

  assert.equal(__test.quantityOf(__test.state.items[0]), 3, 'die Menge kommt aus der Antwort');
  assert.equal(__test.state.items[0].name, 'Basmatireis',
    'der frisch geladene Name darf nicht auf den Stand der Antwort zurueckfallen');
});

test('ein zweiter Schritt springt nicht am ersten, erfolgreichen vorbei zurueck', async () => {
  // Auffrischung startet bei Menge 2, Schritt 1 (2->3) wird BESTAETIGT,
  // Schritt 2 (3->4) laeuft noch, und dann trifft die alte Antwort ein. Setzte
  // sie die Ruecksprung-Grundlage auf ihre 2, landete ein Fehlschlag von
  // Schritt 2 bei 2 - obwohl der Server 3 bestaetigt hat.
  resetPantry();
  __test.state.items = [rice(2)];
  __test.setQuantityDebounceMsForTest(5);

  const toasts = [];
  global.window.yuvomi.showToast = (msg) => toasts.push(msg);
  const alt = deferred();
  let patchZaehler = 0;
  globalThis.__apiStub = {
    get: () => alt.promise,
    patch: async (_p, body) => {
      patchZaehler += 1;
      if (patchZaehler === 1) return { data: rice(body.quantity) };   // Schritt 1: Erfolg
      throw Object.assign(new Error('nope'), { data: { error: 'kaputt' } });
    },
  };

  const laden = __test.loadPantry();          // Schnappschuss: 2
  const { row } = makeRow();
  __test.adjustQuantity(__test.state.items[0], +1, row);   // 2 -> 3
  await settled();                                          // bestaetigt
  assert.equal(__test.quantityOf(__test.state.items[0]), 3);

  __test.adjustQuantity(__test.state.items[0], +1, row);   // 3 -> 4, ausstehend
  alt.resolve({ data: [rice(2)], locations: [], categories: [] });
  await laden;
  await settled();                                          // Schritt 2 scheitert

  assert.equal(__test.quantityOf(__test.state.items[0]), 3,
    'der Ruecksprung gehoert auf die bestaetigte 3, nicht auf die 2 des alten Schnappschusses');
  delete global.window.yuvomi.showToast;
});

/** Ein von Hand aufloesbares Versprechen - damit steht die Reihenfolge fest. */
function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

test('eine Antwort, die den PATCH ueberholt hat, dreht den Schritt nicht zurueck', async () => {
  resetPantry();
  __test.state.items = [rice(2)];
  __test.setQuantityDebounceMsForTest(5);

  const gate = deferred();
  globalThis.__apiStub = {
    get: () => gate.promise,
    patch: async (_p, body) => ({ data: rice(body.quantity) }),
  };

  // 1. Die Auffrischung geht los, ihr Schnappschuss zeigt noch die 2.
  const loading = __test.loadPantry();
  // 2. Der Schritt und sein PATCH laufen komplett durch.
  const { row } = makeRow();
  __test.adjustQuantity(__test.state.items[0], +1, row);
  await settled();
  assert.equal(__test.quantityOf(__test.state.items[0]), 3);
  // 3. ERST JETZT trifft die alte Antwort ein - ein Merker, der beim
  //    PATCH-Erfolg verschwaende, waere hier schon weg.
  gate.resolve({ data: [rice(2)], locations: [], categories: [] });
  await loading;

  assert.equal(__test.quantityOf(__test.state.items[0]), 3,
    'die bestaetigte Menge muss die aeltere Antwort ueberstehen');
});

test('ein spaeter begonnenes Laden raeumt den Merker - fremde Aenderungen kommen durch', async () => {
  resetPantry();
  __test.state.items = [rice(2)];
  __test.setQuantityDebounceMsForTest(5);

  globalThis.__apiStub = {
    get: async () => ({ data: [rice(9)], locations: [], categories: [] }),
    patch: async (_p, body) => ({ data: rice(body.quantity) }),
  };

  const { row } = makeRow();
  __test.adjustQuantity(__test.state.items[0], +1, row);
  await settled();
  assert.equal(__test.quantityOf(__test.state.items[0]), 3);

  // Dieses Laden beginnt NACH der Bestaetigung: jemand anderes hat den Vorrat
  // aufgefuellt. Haelt der Merker hier noch, waere der Server unwirksam.
  await __test.loadPantry();
  assert.equal(__test.quantityOf(__test.state.items[0]), 9);
  assert.equal(__test.intents.size, 0, 'kein Rest im Merker');
});

test('scheitert der PATCH, bleibt kein Merker stehen', async () => {
  resetPantry();
  __test.state.items = [rice(2)];
  __test.setQuantityDebounceMsForTest(5);

  const toasts = [];
  global.window.yuvomi.showToast = (msg) => toasts.push(msg);
  globalThis.__apiStub = {
    get: async () => ({ data: [rice(2)], locations: [], categories: [] }),
    patch: async () => { throw Object.assign(new Error('nope'), { data: { error: 'kaputt' } }); },
  };

  const { row } = makeRow();
  __test.adjustQuantity(__test.state.items[0], +1, row);
  await settled();

  assert.equal(__test.quantityOf(__test.state.items[0]), 2, 'zurueckgedreht');
  assert.equal(__test.intents.size, 0, 'ein gescheiterter Wunsch darf nichts auftragen');
  assert.equal(toasts.length, 1);
  delete global.window.yuvomi.showToast;
});

test('eine aeltere Antwort, die NACH einer juengeren landet, fasst den Stand nicht mehr an', async () => {
  // Der Fall, den `settledAt` allein nicht deckt (Codex-Befund P1 zu PR #1072).
  resetPantry();
  __test.state.items = [rice(2)];
  __test.setQuantityDebounceMsForTest(5);

  const alt = deferred();   // Schnappschuss VOR dem Schritt
  const neu = deferred();   // Schnappschuss NACH der Bestaetigung
  const gates = [alt, neu];
  globalThis.__apiStub = {
    get: () => gates.shift().promise,
    patch: async (_p, body) => ({ data: rice(body.quantity) }),
  };

  const ladenAlt = __test.loadPantry();            // beginnt zuerst
  const { row } = makeRow();
  __test.adjustQuantity(__test.state.items[0], +1, row);
  await settled();                                  // PATCH bestaetigt
  const ladenNeu = __test.loadPantry();            // beginnt danach

  neu.resolve({ data: [rice(3)], locations: [], categories: [] });
  await ladenNeu;
  assert.equal(__test.quantityOf(__test.state.items[0]), 3);
  assert.equal(__test.intents.size, 0, 'die juengere Antwort kennt den Wert, der Eintrag darf gehen');

  alt.resolve({ data: [rice(2)], locations: [], categories: [] });
  await ladenAlt;
  assert.equal(__test.quantityOf(__test.state.items[0]), 3,
    'eine ueberholte Antwort darf den bereits angewandten Stand nicht mehr ueberschreiben');
});

test('scheitert der PATCH, springt die Menge auf den FRISCHEN Serverstand zurueck', async () => {
  // Lokal 2, jemand anderes fuellt auf 5 auf, hier wird auf 3 getippt und der
  // PATCH scheitert: der Ruecksprung muss 5 treffen. Die 2 hatte der Server nie
  // - und `applyPendingQuantities` ist die letzte Stelle, die die 5 noch sieht.
  resetPantry();
  __test.state.items = [rice(2)];
  __test.setQuantityDebounceMsForTest(5);

  const toasts = [];
  global.window.yuvomi.showToast = (msg) => toasts.push(msg);
  globalThis.__apiStub = {
    get: async () => ({ data: [rice(5)], locations: [], categories: [] }),
    patch: async () => { throw Object.assign(new Error('nope'), { data: { error: 'kaputt' } }); },
  };

  const { row } = makeRow();
  __test.adjustQuantity(__test.state.items[0], +1, row);
  await __test.loadPantry();
  assert.equal(__test.quantityOf(__test.state.items[0]), 3, 'der Schritt ueberlebt die Auffrischung');

  await settled();
  assert.equal(__test.quantityOf(__test.state.items[0]), 5,
    'der Ruecksprung muss den frischen Serverstand treffen, nicht den Stand von vor dem Tippen');
  assert.equal(toasts.length, 1);
  delete global.window.yuvomi.showToast;
});

test('die Zeile zeigt die Absicht, nicht den Serverstand', async () => {
  // Die Trennung selbst: `state.items` behaelt, was der Server sagte, und die
  // Ueberlagerung liefert, was gezeigt wird - samt der davon abgeleiteten
  // Angaben. Ohne diesen Test bliebe `withIntent` ungeprueft (gemessen: das
  // Totstellen der Ueberlagerung liess alle anderen Faelle gruen).
  resetPantry();
  __test.state.items = [rice(2)];
  __test.setQuantityDebounceMsForTest(5000);   // der PATCH kommt hier nie dran

  globalThis.__apiStub = { patch: async () => ({ data: rice(3) }) };
  const { row } = makeRow();
  __test.adjustQuantity(__test.state.items[0], +1, row);

  assert.equal(__test.state.items[0].quantity, 2, 'der Serverstand bleibt unberuehrt');
  assert.equal(__test.quantityOf(__test.state.items[0]), 3, 'die Zeile zeigt die Absicht');
  const gezeigt = __test.withIntent(__test.state.items[0]);
  assert.equal(gezeigt.quantity, 3, 'und die abgeleiteten Angaben rechnen damit');
  assert.equal(__test.state.items[0].quantity, 2, 'die Ueberlagerung ist eine Kopie, kein Schreiben');
});

test('ein ueberholter, aber erfolgreicher Schritt landet im Serverstand', async () => {
  // Zwei Schritte, der erste gelingt und ist da schon ueberstimmt. Sein
  // Ergebnis gehoert trotzdem verbucht - sonst faellt ein Fehlschlag des
  // zweiten an ihm vorbei auf einen Stand zurueck, den der Server nicht hat.
  resetPantry();
  __test.state.items = [rice(2)];
  __test.setQuantityDebounceMsForTest(5);

  const tore = [deferred(), deferred()];
  let n = 0;
  globalThis.__apiStub = { get: async () => ({ data: [rice(2)], locations: [], categories: [] }),
                           patch: () => tore[n++].promise };
  const { row } = makeRow();
  __test.adjustQuantity(__test.state.items[0], +1, row);           // 2 -> 3
  await new Promise((r) => setTimeout(r, 15));                     // Timer 1 feuert
  __test.adjustQuantity(__test.state.items[0], +1, row);           // 3 -> 4, ueberstimmt
  await new Promise((r) => setTimeout(r, 15));                     // Timer 2 feuert

  tore[0].resolve({ data: rice(3) });                              // erster: Erfolg
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(__test.state.items[0].quantity, 3,
    'der bestaetigte Wert des ueberholten Schritts gehoert in den Serverstand');
  assert.equal(__test.quantityOf(__test.state.items[0]), 4, 'die Zeile zeigt weiter die 4');

  global.window.yuvomi.showToast = () => {};
  tore[1].promise.catch(() => {});
  tore[1].resolve(Promise.reject(Object.assign(new Error('nope'), { data: { error: 'kaputt' } })));
  await settled();
  assert.equal(__test.quantityOf(__test.state.items[0]), 3,
    'der Fehlschlag faellt auf die bestaetigte 3, nicht auf die 2 von vor beiden');
  delete global.window.yuvomi.showToast;
});

test('eine aeltere Auffrischung ueberschreibt keine juengere', async () => {
  // Die reine Ladeordnung, ohne Absicht im Spiel - sonst faengt die
  // Bestaetigungswache den Fall mit und die Ordnung bliebe ungeprueft.
  resetPantry();
  __test.state.items = [rice(2)];

  const alt = deferred();
  const antworten = [() => alt.promise,
                     async () => ({ data: [rice(9)], locations: [], categories: [] })];
  globalThis.__apiStub = { get: () => antworten.shift()() };

  const ladenAlt = __test.loadPantry();      // beginnt zuerst
  await __test.loadPantry();                 // beginnt danach, landet zuerst
  assert.equal(__test.state.items[0].quantity, 9);

  alt.resolve({ data: [rice(2)], locations: [], categories: [] });
  await ladenAlt;
  assert.equal(__test.state.items[0].quantity, 9,
    'die ueberholte Antwort darf den juengeren Stand nicht ersetzen');
});

// --------------------------------------------------------
// Kopfregel mobil (2026-09-26): die Chipreihe steht IM Port
// --------------------------------------------------------

// Die Filter-Chips waren eine feste Zeile zwischen Kopf und Liste und hielten
// den Port mobil bei y181 fest. Jetzt sind sie das erste Kind von #pantry-list
// und scrollen mit weg - das geht nur, wenn der Neuaufbau der Liste sie stehen
// laesst. `renderList()` laeuft bei jedem Filter, jeder Suche und jedem
// ±-Schritt; ein nacktes `replaceChildren()` warf die Reihe beim ersten Mal
// aus dem DOM, und die Filter waeren danach verschwunden.
test('renderList() laesst die Chipreihe als erstes Kind des Ports stehen', () => {
  resetPantry();
  const chipRow = makeNode();
  const list = makeNode();
  list.querySelector = (sel) => (sel === ':scope > #pantry-filters' ? chipRow : null);
  list.replaceChildren = (...kids) => { list.children = [...kids]; };
  list.children = [chipRow, makeNode(), makeNode()];
  __test.setContainerForTest({ querySelector: (sel) => (sel === '#pantry-list' ? list : null) });

  // Der Leerzustand baut Text-Knoten; der generische Knoten reicht dafuer.
  const zuvor = global.document.createTextNode;
  global.document.createTextNode = () => makeNode();
  try {
    __test.renderList();
  } finally {
    global.document.createTextNode = zuvor;
  }

  assert.equal(list.children[0], chipRow, 'die Chipreihe muss den Neuaufbau als erstes Kind ueberleben');
  assert.equal(list.children.filter((c) => c === chipRow).length, 1, 'und genau einmal');
  assert.ok(list.children.length >= 2, 'Gegenprobe: hinter der Reihe steht der neue Inhalt (hier der Leerzustand)');
});

// --------------------------------------------------------
// R24 E2: keine Seitenspalte, der Status steht in der Metazeile
// --------------------------------------------------------

// Am Telefon stand der Status mal neben, mal unter dem Namen, am Desktop frei
// schwebend - jetzt immer nach der Menge in der Metazeile.
test('R24: der Status steht in der Metazeile nach der Menge, nicht neben dem Namen', () => {
  resetPantry();
  __test.state.todayKey = '2026-09-27';
  const item = rice(1, { id: 7, name: 'Vollmilch', expires_on: '2026-09-29', min_quantity: 2, location_name: 'fridge' });
  // The row stands for its product (#1448, step 3): "Running low" is the
  // product's stock, which rowOptions() or productEl() hands to the row.
  const wrap = __test.rowEl(item, { batch: false, total: null, stock: { out: false, low: true } });
  const li = byClass(wrap, 'pantry-row')[0] ?? wrap;
  const headline = byClass(li, 'pantry-row__headline')[0];
  assert.equal(byClass(headline, 'pantry-badge').length, 0, 'kein Etikett neben dem Namen');
  const meta = byClass(li, 'pantry-row__meta')[0];
  const kids = meta.children.map((c) => c.className);
  assert.equal(kids[0], 'pantry-row__quantity', 'die Menge fuehrt');
  assert.equal(kids[1], 'pantry-row__badges', 'der Status folgt ihr');
  assert.equal(kids[2], 'pantry-row__where', 'MHD und Ort danach, als ein Knoten');
  assert.deepEqual(byClass(meta, 'pantry-badge').map(textOf), ['pantry.badgeExpiresDays{"count":2}', 'pantry.badgeLow']);
  const where = meta.children[2];
  assert.equal(where.children[0].className, 'pantry-row__lead-sep', 'der Trenner vor dem MHD ist ein eigener Knoten');
  assert.ok(!where.children[1].textContent.startsWith(' · '), 'das MHD beginnt nicht mit dem Trenner');
});

// Codex P2 zu R10 L4: das Panel zeichnete aus `withIntent`, der Klick holte den
// Artikel aber aus dem nackten Serverstand. Stepper-Schritt, Zeile im Panel
// oeffnen, anderes Feld speichern - und der PUT schrieb die alte Menge zurueck.
// Gemessen am Feld, das der Dialog wirklich fuellt, fuer BEIDE Einstiege.
test('der Bearbeiten-Dialog zeigt die Menge eines noch entprellten Schritts', () => {
  resetPantry();
  __test.state.items = [rice(1, { id: 2, name: 'Milch' })];
  __test.intents.set(2, { quantity: 4, seq: 1, timer: null, flush: () => {} });

  const fieldsOf = (open) => {
    const fields = {};
    const panel = {
      querySelector: (sel) => {
        fields[sel] ??= { value: '', dataset: {}, addEventListener() {} };
        return fields[sel];
      },
    };
    open.onSave(panel);
    return fields;
  };
  const opened = [];
  globalThis.__openModal = (opts) => { opened.push(opts); };
  try {
    const row = { dataset: { id: '2' } };
    const editBtn = { dataset: { action: 'edit' }, closest: (sel) => (sel === '.pantry-row[data-id]' ? row : null) };
    __test.onListClick({ target: { closest: (sel) => (sel === '[data-action]' ? editBtn : null) } });
    assert.equal(opened.length, 1, 'die Listenzeile oeffnet den Dialog');
    assert.equal(fieldsOf(opened[0])['#pantry-quantity'].value, '4', 'die Menge der Absicht, nicht der Serverstand 1');

    // Gegenprobe ohne Absicht: der Serverstand.
    __test.intents.clear();
    __test.onListClick({ target: { closest: (sel) => (sel === '[data-action]' ? editBtn : null) } });
    assert.equal(fieldsOf(opened[1])['#pantry-quantity'].value, '1');
  } finally {
    delete globalThis.__openModal;
    resetPantry();
  }
});

/* R16 Schritt 2b (Critique 2026-10-05, Kuechenregel in DESIGN.md): der Vorrat
 * war der letzte Kuechen-Reiter ohne Loesch-Wisch. Gegen den Stand davor rot
 * gelaufen (rowEl lieferte die nackte Zeile, wirePantrySwipe fehlte). */
test('R16: die Vorratszeile liegt auf einer Wisch-Buehne - Zeilenende loescht, Stepper und Warenkorb sind Ausnahmezone', () => {
  resetPantry();
  const wrap = __test.rowEl({ id: 7, name: 'Reis', quantity: 2, unit: 'kg' });
  assert.match(wrap.className, /\bswipe-row\b/, 'das Listenelement ist die Buehne');
  assert.equal(wrap.dataset.swipeId, '7');
  assert.match(wrap.children[0].outerHTML, /^<div class="swipe-reveal swipe-reveal--delete swipe-reveal--trailing" aria-hidden="true">/, 'das Panel am Zeilenende');
  const row = wrap.children.at(-1);
  assert.match(row.className, /\blist-row pantry-row\b/, 'die Zeile liegt als letztes Kind in der Buehne');
  assert.equal(row.dataset.id, '7', 'die Zeile behaelt ihre id - Klick, Stepper und Auffrischung suchen sie dort');

  assert.equal(typeof __test.wirePantrySwipe, 'function');
  const optionen = __test.wirePantrySwipe(makeNode());
  assert.equal(optionen.card, '.pantry-row');
  assert.equal(optionen.leading, undefined, 'nur eine Seite: am Zeilenanfang gibt es nichts zu erledigen');
  assert.equal(optionen.trailing.reveal, '.swipe-reveal--delete');
  assert.equal(optionen.trailing.flyOut, true, 'die Zeile geht - die Flaeche laeuft zur vollen Breite, bevor sie zusammenklappt (#1804)');
  for (const zone of ['.pantry-stepper', '.pantry-row__cart']) {
    assert.ok(optionen.ignore.split(',').map((s) => s.trim()).includes(zone), `${zone} ist Ausnahmezone`);
  }
});

test('R16: ein Werkzeugmenue mit einem einzigen Eintrag ist ein direkter Knopf', async () => {
  const { pageToolsMenuHtml } = await import('../public/utils/popover-menu.ts');
  const einer = pageToolsMenuHtml({ id: 'x-menu', label: 'Mehr', items: [{ action: 'manage-locations', label: 'Lagerorte verwalten', icon: 'map-pin' }] });
  assert.match(einer, /<button type="button" class="btn btn--secondary btn--icon page-tools-btn page-tools-btn--direct"\s+data-action="manage-locations"\s+aria-label="Lagerorte verwalten" title="Lagerorte verwalten">/);
  assert.match(einer, /data-lucide="map-pin"/, 'das Icon der Handlung, kein Auslassungszeichen');
  assert.doesNotMatch(einer, /popovertarget|role="menu"|ellipsis/, 'kein Menue, kein Popover');
  const zwei = pageToolsMenuHtml({ id: 'x-menu', label: 'Mehr', items: [
    { action: 'a', label: 'A', icon: 'tag' }, { separator: true }, { action: 'b', label: 'B', icon: 'tag' }] });
  assert.match(zwei, /popovertarget="x-menu"[\s\S]*role="menu"/, 'ab zwei Eintraegen das Menue');
  const schalter = pageToolsMenuHtml({ id: 'x-menu', label: 'Mehr', items: [{ action: 'a', label: 'A', icon: 'tag', checked: true }] });
  assert.match(schalter, /role="menuitemcheckbox"/, 'ein Schalter bleibt im Menue - sein Zustand braucht den Haken');
});

// #1997: kommt die Antwort auf "Speichern" erst, nachdem der Nutzer den Dialog
// geschlossen und einen anderen geoeffnet hat, darf das force-Schliessen nur
// den eigenen treffen. Ob der Slot noch denselben Dialog haelt, entscheidet
// closeModal({ context }) in components/modal/ (test-modal-dead-time.js);
// hier zaehlt die Verdrahtung: der echte Klick auf Speichern reicht den
// Kontext von VOR der Anfrage hinein - beim Anlegen wie beim Aendern.
test('#1997: Artikel speichern - eine spaete Antwort schliesst nur mit dem Kontext von VOR der Anfrage', async () => {
  for (const [name, mode, item] of [['anlegen', 'create', null], ['aendern', 'edit', rice(2)]]) {
    resetPantry();
    __test.state.items = item ? [item] : [];
    __test.setContainerForTest(makeNode());
    let kontext = 'eigener-dialog';
    const geschlossen = [];
    const toasts = [];
    const klicks = {};
    const felder = {};
    const panel = {
      querySelector: (sel) => {
        felder[sel] ??= { value: '', dataset: {}, addEventListener(typ, fn) { klicks[sel] = fn; } };
        return felder[sel];
      },
      querySelectorAll: () => [],
    };
    let optionen = null;
    globalThis.__openModal = (opts) => { optionen = opts; };
    globalThis.__modalContextId = () => kontext;
    globalThis.__closeModal = (opts) => { geschlossen.push(opts ?? {}); return true; };
    global.window.yuvomi.showToast = (msg, art) => toasts.push([msg, art]);
    const schreibe = async () => { kontext = 'ein-anderer-dialog'; return { data: rice(3, { name: 'Reis' }) }; };
    globalThis.__apiStub = { post: schreibe, put: schreibe, get: async () => ({ data: [rice(3)], locations: [], categories: [] }) };
    try {
      __test.openItemModal(mode, item);
      optionen.onSave(panel);
      felder['#pantry-name'].value = 'Reis';
      await klicks['#pantry-save']();
      assert.equal(geschlossen.length, 1, `${name}: genau ein Schliessen (${JSON.stringify(geschlossen)})`);
      assert.equal(geschlossen[0].force, true, `${name}: force wie bisher`);
      assert.equal(geschlossen[0].context, 'eigener-dialog',
        `${name}: geschlossen wird ohne den Kontext von vor der Anfrage - die spaete Antwort traefe den Dialog, der jetzt offen ist`);
      assert.equal(toasts.some(([, art]) => art === 'danger'), false, `${name}: der Erfolg ist kein Fehler (${JSON.stringify(toasts)})`);
    } finally {
      delete globalThis.__openModal;
      delete globalThis.__modalContextId;
      delete globalThis.__closeModal;
      delete global.window.yuvomi.showToast;
      resetPantry();
    }
  }
});

// #2810: the API takes the storage location as a number; digit text is only a
// legacy form. The real save click sends the option's value as a number, and
// "no place" (the empty option) as null.
test('#2810: Artikel speichern schickt den Lagerort als Zahl, ohne Ort null', async () => {
  const g = /** @type {any} */ (globalThis);
  for (const [value, expected] of /** @type {Array<[string, number | null]>} */ ([['3', 3], ['', null]])) {
    resetPantry();
    __test.state.items = [];
    __test.setContainerForTest(makeNode());
    /** @type {Record<string, any>} */
    const klicks = {};
    /** @type {Record<string, any>} */
    const felder = {};
    const panel = {
      querySelector: (/** @type {string} */ sel) => {
        felder[sel] ??= { value: '', dataset: {}, addEventListener(/** @type {string} */ _typ, /** @type {any} */ fn) { klicks[sel] = fn; } };
        return felder[sel];
      },
      querySelectorAll: () => [],
    };
    /** @type {any} */
    let optionen = null;
    /** @type {any} */
    let gesendet = null;
    g.__openModal = (/** @type {any} */ opts) => { optionen = opts; };
    g.__modalContextId = () => 'dialog';
    g.__closeModal = () => true;
    g.window.yuvomi.showToast = () => {};
    g.__apiStub = {
      post: async (/** @type {string} */ _path, /** @type {any} */ body) => { gesendet = body; return { data: rice(3, { name: 'Reis' }) }; },
      get: async () => ({ data: [rice(3)], locations: [], categories: [] }),
    };
    try {
      __test.openItemModal('create', null);
      optionen.onSave(panel);
      felder['#pantry-name'].value = 'Reis';
      felder['#pantry-location'] = { value, dataset: {}, addEventListener() {} };
      await klicks['#pantry-save']();
      assert.strictEqual(gesendet?.location_id, expected, `Ort ${JSON.stringify(value)}`);
    } finally {
      delete g.__openModal;
      delete g.__modalContextId;
      delete g.__closeModal;
      delete g.window.yuvomi.showToast;
      resetPantry();
    }
  }
});

// --------------------------------------------------------
// #1448 Schritt 2: Produkte ueber den Chargen
// --------------------------------------------------------

/** Every node of a built tree, depth first (strings from `append` are skipped). */
function nodesOf(node) {
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    out.push(n);
    for (const kid of n.children ?? []) walk(kid);
  };
  walk(node);
  return out;
}
const hasClass = (n, cls) => String(n.className ?? '').split(/\s+/).includes(cls);
const byClass = (root, cls) => nodesOf(root).filter((n) => hasClass(n, cls));
/** The text a tree shows: textContent of the leaves plus strings appended. */
function textOf(node) {
  if (typeof node === 'string') return node;
  // A node lit drew (test/fake-dom.js) holds its whole text, a makeNode() stub only its own.
  if (node.childNodes) return node.textContent;
  return (node.textContent ?? '') + (node.children ?? []).map(textOf).join('');
}

const CATS = [
  { name: 'Milchprodukte', icon: 'milk', sort_order: 0 },
  { name: 'Haushalt', icon: 'spray-can', sort_order: 1 },
  { name: 'Sonstiges', icon: 'tag', sort_order: 2 },
];
const LOCS = [{ id: 1, name: 'Garage' }, { id: 2, name: 'Dachboden' }, { id: 3, name: 'Speisekammer' }];
const batch = (id, productId, extra) => ({
  id, product_id: productId, quantity: 1, unit: 'pcs', min_quantity: null, expires_on: null,
  category: 'Sonstiges', location_id: null, location_name: null, notes: null, ...extra,
});

/**
 * Milk in two places (one batch expired), passata twice in one place, butter
 * once, toothpaste with none. Since step 3 the minimum is the product's and the
 * API returns it on every batch: milk 3 l against 4 is low, toothpaste (none
 * left) has a minimum of 3.
 */
function groupedPantry() {
  resetPantry();
  __test.expandedProducts.clear();
  __test.state.categories = CATS;
  __test.state.locations = LOCS;
  __test.state.todayKey = '2026-10-19';
  __test.state.products = [
    { id: 10, name: 'Milch', unit: 'l', category: 'Milchprodukte', batch_count: 2, min_quantity: 4 },
    { id: 11, name: 'Passata', unit: 'can', category: 'Sonstiges', batch_count: 2, min_quantity: null },
    { id: 12, name: 'Butter', unit: 'pcs', category: 'Milchprodukte', batch_count: 1, min_quantity: null },
    { id: 13, name: 'Zahnpasta', unit: 'pcs', category: 'Haushalt', batch_count: 0, min_quantity: 3 },
  ];
  __test.state.items = [
    batch(1, 10, { name: 'Milch', unit: 'l', quantity: 2, category: 'Milchprodukte', location_id: 2, location_name: 'Dachboden', expires_on: '2026-10-28', min_quantity: 4 }),
    batch(2, 10, { name: 'Milch', unit: 'l', quantity: 1, category: 'Milchprodukte', location_id: 1, location_name: 'Garage', expires_on: '2026-10-18', min_quantity: 4 }),
    batch(3, 11, { name: 'Passata', unit: 'can', quantity: 2, location_id: 3, location_name: 'Speisekammer', expires_on: '2026-11-08' }),
    batch(4, 11, { name: 'Passata', unit: 'can', quantity: 4, location_id: 3, location_name: 'Speisekammer', expires_on: '2027-08-15' }),
    batch(5, 12, { name: 'Butter', category: 'Milchprodukte', location_id: 1, location_name: 'Garage' }),
  ];
}

test('#1448: ohne Filter gliedert die Liste nach Kategorie, darin nach Produkt; Chargen nach Ort und MHD', () => {
  groupedPantry();
  const sections = __test.productSections(__test.state.items);
  assert.deepEqual(sections.map((s) => s.key), ['Milchprodukte', 'Haushalt', 'Sonstiges'],
    'Reihenfolge der Einkaufs-Kategorien (sort_order), nicht alphabetisch');
  assert.deepEqual(sections.map((s) => s.products.map((p) => p.name)),
    [['Butter', 'Milch'], ['Zahnpasta'], ['Passata']], 'Produkte nach Namen');
  const milk = sections[0].products[1];
  assert.deepEqual(milk.batches.map((b) => b.id), [2, 1], 'Garage vor Dachboden: die Reihenfolge der Lagerorte');
  const passata = sections[2].products[0];
  assert.deepEqual(passata.batches.map((b) => b.id), [3, 4], 'ein Ort: das fruehere MHD zuerst');
  assert.equal(sections[1].products[0].batches.length, 0, 'das Produkt ohne Charge steht in seiner Kategorie');

  // Gegenprobe: eine Kategorie ohne Produkt bildet keinen Abschnitt, und ein
  // Produkt ohne Kategorie landet unter "Sonstiges".
  __test.state.products = __test.state.products.filter((p) => p.id !== 13);
  __test.state.products[0] = { ...__test.state.products[0], category: '' };
  for (const item of __test.state.items) if (item.product_id === 10) item.category = null;
  const again = __test.productSections(__test.state.items);
  assert.deepEqual(again.map((s) => s.key), ['Milchprodukte', 'Sonstiges']);
  assert.deepEqual(again[1].products.map((p) => p.name), ['Milch', 'Passata']);
});

test('#1448: die Suche zeigt ein Produkt ganz - ueber den Ort gefunden aufgeklappt, ueber den Namen nicht', () => {
  groupedPantry();
  __test.state.query = 'dachboden';
  // visibleItems() liefert nur die Charge im Keller; das Produkt kommt ganz.
  const matching = __test.state.items.filter((i) => i.location_name === 'Dachboden');
  const sections = __test.productSections(matching);
  assert.deepEqual(sections.flatMap((s) => s.products.map((p) => p.name)), ['Milch'], 'kein leeres Produkt ohne Namenstreffer');
  const milk = sections[0].products[0];
  assert.equal(milk.batches.length, 2, 'beide Chargen, auch die in der Garage');
  assert.equal(milk.openForSearch, true, 'ueber eine Charge gefunden: aufgeklappt, sonst saehe man den Treffer nicht');

  __test.state.query = 'milch';
  const byName = __test.productSections(__test.state.items.filter((i) => i.name === 'Milch'));
  assert.equal(byName[0].products[0].openForSearch, false, 'Namenstreffer: so zu, wie gemerkt');

  __test.state.query = 'zahn';
  const empty = __test.productSections([]);
  assert.deepEqual(empty.flatMap((s) => s.products.map((p) => p.name)), ['Zahnpasta'], 'das leere Produkt findet sein Name');
});

test('the pantry search falls back to scattered characters only when nothing holds the query as typed', () => {
  groupedPantry();
  __test.state.query = 'mlch';
  assert.deepEqual(__test.visibleItems().map((i) => i.id), [1, 2], 'Milch without its i');
  const names = () => __test.productSections(__test.visibleItems()).flatMap((s) => s.products.map((p) => p.name));
  assert.deepEqual(names(), ['Milch']);
  assert.equal(__test.productSections(__test.visibleItems())[0].products[0].openForSearch, false, 'found by its name: stays closed');
  __test.state.query = 'zhnpst';
  assert.deepEqual(names(), ['Zahnpasta'], 'a product without batches too');

  // "but" is in Butter as typed, so Blaubeertorte (b-u-t scattered) stays out.
  __test.state.items.push(batch(6, 14, { name: 'Blaubeertorte' }));
  __test.state.query = 'but';
  assert.deepEqual(names(), ['Butter']);

  // Two characters are not enough for the fallback.
  __test.state.query = 'mc';
  assert.deepEqual(names(), []);
});

test('the fuzzy fallback reads names only, and no filter switches it on', () => {
  groupedPantry();
  __test.state.items.push(batch(6, 14, { name: 'Erbsen', location_id: 1, location_name: 'Gefrierschrank Keller', notes: 'erst im Winter essen, immer reichlich' }));
  __test.state.query = 'eier';
  assert.deepEqual(__test.visibleItems(), [], '"eier" is scattered over the place and the note, not over a name');
  __test.state.query = 'gefrier';
  assert.deepEqual(__test.visibleItems().map((i) => i.id), [6], 'as typed, the place still counts');

  // Found as typed somewhere in the pantry: the filter hiding it is no reason to guess.
  __test.state.items.push(batch(7, 15, { name: 'Paprika-Essig sauer', expires_on: '2026-10-01' }));
  __test.state.query = 'passa';
  __test.state.filter = 'expired';
  assert.deepEqual(__test.visibleItems(), [], 'Passata exists, only not expired: no substitute (P-a-prika-E-s-s-ig s-a-uer) for it');
  // Counter-check: without Passata the same query falls back.
  __test.state.items = __test.state.items.filter((i) => i.product_id !== 11);
  __test.state.products = __test.state.products.filter((p) => p.id !== 11);
  __test.state.query = 'papka';
  assert.deepEqual(__test.visibleItems().map((i) => i.id), [7]);
});

test('#3842: characters scattered over a name are no match, a close one is', () => {
  groupedPantry();
  const listed = (/** @type {string} */ name, /** @type {string} */ query) => {
    __test.state.items = [batch(6, 14, { name })];
    __test.state.products = [];
    __test.state.query = query;
    return __test.visibleItems().length === 1;
  };
  for (const [name, query] of [
    ['Kartoffelpüree Instant', 'reis'], // r, e in one word, i, s in the next
    ['Bananentoast mit Marmelade', 'bntm'], // more left out than typed
    ['Sonnenblumenkerne', 'ske'],
  ]) assert.equal(listed(name, query), false, `${query} / ${name}`);
  for (const [name, query] of [
    ['Milch', 'mlch'], ['Hafermilch', 'mlch'], ['Zahnpasta', 'zhnpst'], ['Paprika-Essig sauer', 'papka'],
    ['Spaghetti', 'spgtt'], ['Bunte Tomaten', 'bntm'], ['Olivenöl nativ', 'olvöl'], ['Crème fraîche', 'crm frch'],
  ]) assert.equal(listed(name, query), true, `${query} / ${name}`);
});

test('fuzzy matches: the closest name leads its section, sections and urgency keep their order', () => {
  groupedPantry();
  __test.state.items.push(
    batch(6, 14, { name: 'Bunte Tomaten', expires_on: '2026-10-01' }),
    batch(7, 15, { name: 'Zuckerbntm', expires_on: '2026-10-05' }),
    batch(8, 16, { name: 'Bento Mix', category: 'Haushalt', expires_on: '2026-10-03' }),
  );
  __test.state.query = 'bntm';
  // "Zuckerbntm" holds it as typed: the others stay out.
  assert.deepEqual(__test.visibleItems().map((i) => i.id), [7]);
  __test.state.items = __test.state.items.map((i) => (i.id === 7 ? { ...i, name: 'Zuckerbntxm' } : i));
  const sections = __test.productSections(__test.visibleItems());
  assert.deepEqual(sections.map((s) => s.key), ['Haushalt', 'Sonstiges'], 'the order of the categories, not of the scores');
  assert.deepEqual(sections[1].products.map((p) => p.name), ['Zuckerbntxm', 'Bunte Tomaten'], 'the longer run first, against the alphabet');
  __test.state.filter = 'expired';
  assert.deepEqual(__test.flatItems(__test.visibleItems()).map((i) => i.id), [6, 8, 7], 'expired: by date, whatever the score');

  __test.state.filter = 'low';
  __test.state.items = [
    batch(20, 20, { name: 'Bunte Tomaten', quantity: 1, min_quantity: 10 }),
    batch(21, 21, { name: 'Zuckerbntxm', quantity: 9, min_quantity: 10 }),
  ];
  __test.state.products = [
    { id: 20, name: 'Bunte Tomaten', unit: 'pcs', category: 'Sonstiges', batch_count: 1, min_quantity: 10 },
    { id: 21, name: 'Zuckerbntxm', unit: 'pcs', category: 'Sonstiges', batch_count: 1, min_quantity: 10 },
  ];
  assert.deepEqual(__test.lowProducts().map((p) => p.name), ['Bunte Tomaten', 'Zuckerbntxm'], 'low: the emptier one first');
});

test('#1448: ein Produkt mit EINER Charge ist die heutige Zeile, mit ihrem Ort in der Meta-Zeile', () => {
  groupedPantry();
  const butter = __test.productSections(__test.state.items)[0].products[0];
  const el = __test.productEl(butter);
  assert.match(el.className, /\bswipe-row\b/, 'die Wisch-Buehne der heutigen Zeile');
  const row = el.children.at(-1);
  assert.match(row.className, /^list-row pantry-row$/, 'keine Chargen-Zeile');
  assert.equal(byClass(el, 'pantry-stepper').length, 1, 'mit Stepper');
  assert.equal(textOf(byClass(el, 'list-row__name')[0]), 'Butter');
  assert.match(textOf(byClass(el, 'pantry-row__place')[0]), /Garage/, 'der Ort steht in der Zeile');
  assert.equal(byClass(el, 'pantry-row__total').length, 0, 'keine Summe bei einer Charge');
  assert.equal(byClass(el, 'pantry-product__toggle').length, 0, 'und kein Aufklappen');
});

// Vorrat PR 2c (Phase 4): die Kuerzung um die Kuechen-Leiste stand in kitchen-tabs.css
// (`legacy`) und gewann dort per Spezifitaet; in `pages` gewaenne `.pantry-page { height: 100% }`.
// Der Golden Master misst `height` nicht (STYLE_PROPS, test/page-golden.js).
test('pantry.css steht ganz in `pages`, und unter der Kuechen-Leiste kuerzt die Seite aus EINER Quelle', () => {
  const css = sheet('pantry.css');
  assert.deepEqual(css.rules.filter((r) => r.layer !== 'pages').map((r) => r.selector.trim()), [], 'jede Regel der Seite liegt in @layer pages');
  assert.ok(css.rules.length > 40, 'Vorbedingung: das Blatt ist gelesen');
  const page = elementOf('<main class="has-kitchen-tabs"><div class="pantry-page"></div></main>', '.pantry-page');
  for (const env of [PHONE, DESKTOP]) {
    assert.equal(css.value(page, 'height', { env }), `calc(100% - ${token('--kitchen-tabs-height')})`, `${env.viewport}px`);
    assert.equal(sheet('kitchen-tabs.css').value(page, 'height', { env }), null, 'kitchen-tabs.css nennt .pantry-page nicht mehr');
  }
});

test('Vorrat: bei Bestand 0 ist nur das Minus gesperrt', () => {
  resetPantry();
  const buttons = (/** @type {number} */ quantity) => ['decrease', 'increase']
    .map((action) => __test.rowEl(rice(quantity)).querySelector(`[data-action="${action}"]`)?.hasAttribute('disabled'));
  assert.deepEqual(buttons(0), [true, false]);
  assert.deepEqual(buttons(1), [false, false]);
});

test('#1448: mehrere Chargen - eine Produktzeile mit Summe, zugeklappt, die Chargen darunter als heutige Zeilen', () => {
  groupedPantry();
  const milk = __test.productSections(__test.state.items)[0].products[1];
  const el = __test.productEl(milk);
  assert.match(el.className, /\bpantry-product\b/);
  const [toggle] = byClass(el, 'pantry-product__toggle');
  assert.equal(toggle.getAttribute('type'), 'button', 'ein Knopf: Enter und Leertaste kommen vom Element');
  assert.equal(toggle.dataset.action, 'toggle-product');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'zugeklappt');
  const [region] = byClass(el, 'pantry-batches');
  assert.equal(toggle.getAttribute('aria-controls'), region.id);
  assert.equal(region.hidden, true);
  assert.match(toggle.innerHTML, /list-group__chevron list-group__chevron--collapsed/, 'der Winkel der Gruppenkoepfe, zugeklappt');

  const total = textOf(byClass(el, 'pantry-product__total')[0]);
  assert.match(total, /^pantry\.productTotal/, 'die Summe als eigener Satz');
  assert.match(total, /"quantity":"3 /, '2 l + 1 l');
  assert.match(textOf(byClass(el, 'pantry-product__where')[0]), /pantry\.productPlaces\{"count":2\}/, 'zwei Orte');

  // Die Produktzeile hat keinen Stepper und keinen Wisch; seit Schritt 3 den
  // Warenkorb des Produkts (3 l gegen ein Minimum von 4), neben dem Knopf.
  const head = el.children[0];
  for (const cls of ['pantry-stepper', 'swipe-row', 'swipe-reveal']) {
    assert.equal(byClass(head, cls).length, 0, `kein ${cls} an der Produktzeile`);
  }
  assert.doesNotMatch(el.className, /swipe-row/);
  const [productCart] = byClass(head, 'pantry-row__cart');
  assert.equal(productCart.dataset.action, 'to-shopping-product');
  assert.equal(productCart.dataset.productId, '10');
  assert.ok(!nodesOf(toggle).includes(productCart), 'der Warenkorb steht neben dem Knopf, nicht darin');

  const rows = region.children;
  assert.equal(rows.length, 2);
  for (const wrap of rows) {
    assert.match(wrap.className, /\bswipe-row\b/, 'jede Charge ist die heutige Zeile mit Wisch');
    const row = wrap.children.at(-1);
    assert.match(row.className, /\bpantry-row--batch\b/);
    assert.equal(byClass(wrap, 'pantry-stepper').length, 1, 'mit Stepper');
  }
  const first = rows[0];
  assert.equal(textOf(byClass(first, 'list-row__name')[0]), 'Milch: Garage', 'benannt nach dem Ort, der Produktname fuer Screenreader');
  assert.equal(byClass(first, 'pantry-row__cart').length, 0, 'keine Charge traegt einen Warenkorb: knapp ist das Produkt');
  assert.deepEqual(byClass(first, 'pantry-badge').map(textOf), ['pantry.badgeExpiredYesterday'],
    'die Charge behaelt ihr Ablauf-Badge, aber kein "Fast leer"');
  assert.equal(byClass(rows[1], 'pantry-badge').length, 0, 'die andere Charge: nichts');
  assert.match(textOf(byClass(first, 'pantry-row__date')[0]), /2026/, 'das MHD bleibt an der Charge stehen');
  assert.equal(byClass(first, 'pantry-row__expiry').length, 0, 'nicht als der Knoten, den die schmale Zeile weglaesst');
  const plus = nodesOf(first).find((n) => n.dataset?.action === 'increase');
  assert.match(plus.getAttribute('aria-label'), /Milch, Garage$/, 'der Knopf nennt Produkt und Ort');

  // Ein Ort, zwei Chargen: "2 Chargen" statt "2 Orte".
  const passata = __test.productSections(__test.state.items)[2].products[0];
  assert.match(textOf(byClass(__test.productEl(passata), 'pantry-product__where')[0]), /pantry\.productBatches\{"count":2\}.*Speisekammer/);
});

test('#1448: alle Chargen an EINEM Ort heissen nach ihrem MHD, an verschiedenen Orten nach dem Ort', () => {
  groupedPantry();
  // Passata: beide in der Speisekammer, eine dritte Charge ohne MHD dazu.
  __test.state.items.push(batch(6, 11, { name: 'Passata', unit: 'can', quantity: 1, location_id: 3, location_name: 'Speisekammer' }));
  const passata = __test.productSections(__test.state.items)[2].products[0];
  const el = __test.productEl(passata);
  assert.match(textOf(byClass(el, 'pantry-product__where')[0]), /Speisekammer/, 'der Ort steht einmal, in der Produktzeile');
  const rows = byClass(el, 'pantry-batches')[0].children;
  const titles = rows.map((wrap) => textOf(byClass(wrap, 'list-row__name')[0]));
  assert.deepEqual(titles, [
    'Passata: pantry.bestBefore{"date":"2026-11-08"}',
    'Passata: pantry.bestBefore{"date":"2027-08-15"}',
    'Passata: pantry.noBestBefore',
  ], 'nach Datum benannt, ohne Datum ausdruecklich; der Ort wiederholt sich nicht');
  for (const wrap of rows) {
    assert.equal(byClass(wrap, 'pantry-row__date').length + byClass(wrap, 'pantry-row__expiry').length, 0,
      'das Datum steht im Titel, nicht noch einmal in der Meta-Zeile');
    assert.equal(byClass(wrap, 'pantry-row__place').length, 0);
    const meta = byClass(wrap, 'list-row__meta')[0];
    assert.equal(byClass(meta, 'pantry-row__quantity').length, 1, 'die Menge fuehrt die Meta-Zeile');
  }
  const plus = nodesOf(rows[0]).find((n) => n.dataset?.action === 'increase');
  assert.match(plus.getAttribute('aria-label'), /Passata, pantry\.bestBefore\{"date":"2026-11-08"\}$/, 'der Knopf nennt die Charge so, wie sie heisst');
  // Nach einem Schritt baut refreshRowQuantity die Zeile aus rowOptions neu: dieselbe Benennung.
  assert.equal(__test.rowOptions(passata.batches[0]).byDate, true);

  // Gegenprobe Milch (Garage und Dachboden): der Ort ist der Titel, das Datum steht in der Meta-Zeile.
  const milk = __test.productSections(__test.state.items)[0].products[1];
  const milkRows = byClass(__test.productEl(milk), 'pantry-batches')[0].children;
  assert.deepEqual(milkRows.map((wrap) => textOf(byClass(wrap, 'list-row__name')[0])), ['Milch: Garage', 'Milch: Dachboden']);
  assert.ok(milkRows.every((wrap) => byClass(wrap, 'pantry-row__date').length === 1), 'das MHD in der Meta-Zeile');
  assert.equal(__test.rowOptions(milk.batches[0]).byDate, false);
});

test('#1448: aufklappen schaltet aria-expanded und die Region; der Zustand gilt fuer den Besuch', async () => {
  groupedPantry();
  const milk = __test.productSections(__test.state.items)[0].products[1];
  const el = __test.productEl(milk);
  const [toggle] = byClass(el, 'pantry-product__toggle');
  const [region] = byClass(el, 'pantry-batches');
  toggle.closest = (sel) => (sel === '.pantry-product' ? el : (sel === '[data-action]' ? toggle : null));
  el.querySelector = (sel) => (sel === ':scope > .pantry-batches' ? region : null);

  __test.toggleProduct(toggle);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(region.hidden, false, 'auf: hidden faellt sofort');
  assert.ok(__test.expandedProducts.has(milk.key));

  // Neu gezeichnet (nach einem Schritt, einem Speichern) bleibt es offen.
  const redrawn = __test.productEl(milk);
  assert.equal(byClass(redrawn, 'pantry-product__toggle')[0].getAttribute('aria-expanded'), 'true');
  assert.equal(byClass(redrawn, 'pantry-batches')[0].hidden, false);

  __test.toggleProduct(toggle);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(region.hidden, true, 'zu');
  assert.equal(__test.expandedProducts.has(milk.key), false);

  // Der Klick-Handler der Liste fuehrt dorthin, auch bei Nur-lesen (Positivliste).
  assert.ok(__test.READ_SAFE_ACTIONS.has('toggle-product'));
  __test.onListClick({ target: toggle });
  assert.equal(toggle.getAttribute('aria-expanded'), 'true', 'onListClick klappt auf');
});

test('#1448: ein Produkt ohne Charge steht als "Leer" mit 0 und einem Warenkorb, der den Namen uebergibt', async () => {
  groupedPantry();
  const tooth = __test.productSections(__test.state.items)[1].products[0];
  const el = __test.productEl(tooth);
  const row = el.children.at(-1);
  assert.match(row.className, /\bpantry-row--out\b/);
  assert.equal(textOf(byClass(el, 'pantry-badge')[0]), 'pantry.badgeOut');
  assert.match(textOf(byClass(el, 'pantry-row__quantity')[0]), /^0 /, 'null in seiner Einheit');
  assert.match(textOf(byClass(el, 'pantry-product__min')[0]), /^pantry\.minimumShort\{"quantity":"3 /, 'mit seinem Minimum (Schritt 3)');
  // Like a batch row since R24 (#2364): the name alone in its line, the status
  // after the quantity, the minimum as the second half of the meta line, with
  // its separator as a node of its own ("0 pcs · Out of stock · min. 3 pcs").
  assert.equal(byClass(byClass(el, 'pantry-row__headline')[0], 'pantry-badge').length, 0, 'kein Etikett neben dem Namen');
  const meta = byClass(el, 'pantry-row__meta')[0];
  assert.deepEqual(meta.children.map((c) => c.className), ['pantry-row__quantity', 'pantry-row__badges', 'pantry-row__where']);
  assert.deepEqual(meta.children[2].children.map((c) => c.className), ['pantry-row__lead-sep', 'pantry-product__min']);
  assert.equal(textOf(meta.children[2].children[0]), ' · ');
  assert.equal(byClass(el, 'pantry-stepper').length, 0, 'nichts zu buchen');
  assert.match(el.className, /\bswipe-row\b/, 'wegwischen loescht das leere Produkt (Review #2085, unten)');
  const [cart] = byClass(el, 'pantry-row__cart');
  assert.equal(cart.dataset.action, 'to-shopping-product');
  assert.equal(cart.dataset.productId, '13');
  assert.match(cart.getAttribute('aria-label'), /Zahnpasta$/);

  // Der Weg in den Einkauf: per Produkt-ID, mit der Fehlmenge zum Minimum.
  let posted = null;
  globalThis.__apiStub = {
    get: async () => ({ data: [{ id: 7, name: 'Wocheneinkauf' }] }),
    post: async (path, body) => { posted = { path, body }; return { data: { added: 1, skipped: 0, added_ids: [99] } }; },
  };
  __test.state.lists = null;
  const yuvomi = global.window.yuvomi;
  let toast = null;
  global.window.yuvomi = { showToast(message, tone) { toast = { message, tone }; } };
  try {
    cart.closest = (sel) => (sel === '[data-action]' ? cart : null);
    __test.onListClick({ target: cart });
    for (let i = 0; i < 40 && !toast; i++) await new Promise((r) => setTimeout(r, 5));
  } finally {
    global.window.yuvomi = yuvomi;
  }
  assert.equal(posted.path, '/shopping/7/import-pantry');
  assert.equal(posted.body.items.length, 1);
  assert.equal(posted.body.items[0].pantry_product_id, 13);
  assert.match(posted.body.items[0].quantity, /^3 /, 'die Fehlmenge: 3 gegen ein Minimum von 3');
  assert.equal(toast?.tone, 'success', 'die Meldung des geteilten Uebertrags');
});

test('#1448: mit Filter bleibt die Liste flach je Charge; Ort und Produktsumme stehen in der Meta-Zeile', () => {
  groupedPantry();
  __test.state.filter = 'expired';
  const expired = __test.state.items[1];
  const opts = __test.rowOptions(expired);
  assert.deepEqual(opts, { batch: false, byDate: false, total: 3, stock: null },
    'keine Chargen-Zeile, aber die Summe des Produkts; kein Bestand: knapp ist das Produkt, nicht diese Charge');
  const el = __test.rowEl(expired, opts);
  assert.match(el.children.at(-1).className, /^list-row pantry-row$/);
  assert.equal(textOf(byClass(el, 'list-row__name')[0]), 'Milch', 'der Name des Produkts, nicht der Ort');
  assert.match(textOf(byClass(el, 'pantry-row__place')[0]), /Garage/);
  assert.match(textOf(byClass(el, 'pantry-row__total')[0]), /pantry\.productTotal\{"quantity":"3 /);
  assert.equal(byClass(el, 'pantry-row__expiry').length, 1, 'das MHD wie heute');

  // Gegenprobe: eine Charge ohne Geschwister nennt keine Summe.
  const butter = __test.rowEl(__test.state.items[4], __test.rowOptions(__test.state.items[4]));
  assert.equal(byClass(butter, 'pantry-row__total').length, 0);
  // Und ohne Filter ist dieselbe Milch-Charge eine Chargen-Zeile.
  __test.state.filter = 'all';
  assert.equal(__test.rowOptions(expired).batch, true);
});

test('#1448: renderList zeichnet ohne Filter Produkte in Kategorie-Abschnitten, mit Filter eine flache Liste', () => {
  groupedPantry();
  const list = makeNode();
  list.querySelector = () => null;
  list.replaceChildren = (...kids) => { list.children = [...kids]; };
  __test.setContainerForTest({ querySelector: (sel) => (sel === '#pantry-list' ? list : null), querySelectorAll: () => [] });
  __test.renderList();
  const sections = list.children.filter((c) => hasClass(c, 'pantry-group'));
  assert.equal(sections.length, 3, 'drei Kategorien');
  const title = byClass(sections[0], 'list-group__title')[0];
  assert.equal(textOf(byClass(title, 'list-group__count')[0]), '2', 'die Zahl zaehlt Produkte, nicht Chargen');
  assert.equal(byClass(sections[0], 'pantry-product__toggle').length, 1, 'Milch als Produktzeile');
  assert.equal(byClass(list, 'pantry-product--empty').length, 1, 'Zahnpasta als Leer');

  __test.state.filter = 'expired';
  __test.renderList();
  const flat = list.children.filter((c) => hasClass(c, 'pantry-group'));
  assert.equal(flat.length, 1, 'ein flacher Abschnitt');
  assert.equal(byClass(flat[0], 'list-group__title').length, 0, 'ohne Ueberschrift');
  assert.equal(byClass(flat[0], 'pantry-product__toggle').length, 0, 'keine Produktzeilen');
  assert.equal(byClass(flat[0], 'pantry-product--empty').length, 0, 'das leere Produkt beantwortet keine Packungsfrage');
  assert.deepEqual(byClass(flat[0], 'pantry-row').map((r) => r.dataset.id), ['2'], 'die abgelaufene Charge');

  // Gegenprobe: ein Vorrat nur aus leeren Produkten ist nicht leer.
  __test.state.filter = 'all';
  __test.state.items = [];
  __test.renderList();
  assert.equal(byClass(list, 'pantry-product--empty').length, 4, 'alle vier als Leer, kein Leerzustand');
});

test('#1448: die zugeklappte Produktzeile zeigt das dringendste MHD ihrer Chargen und den Bestand des Produkts', () => {
  groupedPantry();
  // Milch: eine Charge gestern abgelaufen (und knapp), eine laeuft in zwei Tagen ab.
  __test.state.items[0].expires_on = '2026-10-21';
  const milk = __test.productSections(__test.state.items)[0].products[1];
  const el = __test.productEl(milk);
  const head = el.children[0];
  const [slot] = byClass(head, 'pantry-product__badges');
  const badges = byClass(slot, 'pantry-badge');
  assert.deepEqual(badges.map(textOf), ['pantry.badgeExpiredYesterday', 'pantry.badgeLow'],
    'das dringendste MHD (abgelaufen schlaegt bald) und "Fast leer" des Produkts: 3 l gegen 4');
  assert.match(badges[0].className, /pantry-badge--danger/);
  assert.match(badges[1].className, /pantry-badge--warning/);
  assert.ok(nodesOf(byClass(head, 'pantry-product__toggle')[0]).includes(slot), 'im Knopf: der Screenreader liest es mit dem Namen');
  // R24 (#2364): the status follows the total in the meta line, like a batch
  // row's after its quantity; the name stands alone. The places are the second
  // half, with their separator as a node of its own, and on a narrow row with a
  // status they take a line of their own instead of cutting off "Running low".
  assert.equal(byClass(byClass(head, 'pantry-row__headline')[0], 'pantry-badge').length, 0, 'kein Etikett neben dem Namen');
  const meta = byClass(head, 'pantry-row__meta')[0];
  assert.deepEqual(meta.children.map((c) => c.className),
    ['pantry-product__total', 'pantry-row__badges pantry-product__badges', 'pantry-row__where']);
  assert.equal(meta.children[1], slot);
  assert.deepEqual(meta.children[2].children.map((c) => c.className), ['pantry-row__lead-sep', 'pantry-product__where']);
  assert.doesNotMatch(textOf(meta.children[2].children[1]), /^ · /, 'der Trenner steht nur im eigenen Knoten');

  // Nur bald: das Badge der Charge, die zuerst ablaeuft.
  __test.state.items[1].expires_on = '2026-10-23';
  const soon = __test.productEl(__test.productSections(__test.state.items)[0].products[1]);
  assert.equal(textOf(byClass(byClass(soon, 'pantry-product__badges')[0], 'pantry-badge')[0]), 'pantry.badgeExpiresDays{"count":2}');

  // Gegenprobe zum Bestand: mit 5 l ist die Milch nicht mehr knapp, und der Warenkorb geht.
  __test.state.items[0].quantity = 4;
  const enough = __test.productEl(__test.productSections(__test.state.items)[0].products[1]).children[0];
  assert.ok(!byClass(enough, 'pantry-badge').some((b) => /badge(Low|Out)/.test(textOf(b))));
  assert.equal(byClass(enough, 'pantry-row__cart').length, 0);
  __test.state.items[0].quantity = 2;

  // Gegenprobe: alle Chargen in Ordnung (Passata, Monate hin) - kein Badge.
  const passata = __test.productSections(__test.state.items)[2].products[0];
  const calm = __test.productEl(passata).children[0];
  assert.equal(byClass(byClass(calm, 'pantry-product__badges')[0], 'pantry-badge').length, 0);
});

test('Nach einem Schritt an einer Charge traegt der Warenkorb der Produktzeile sein Zeichen', () => {
  groupedPantry();
  const milk = __test.productSections(__test.state.items)[0].products[1];
  const actions = byClass(__test.productEl(milk).children[0], 'pantry-product__actions')[0];
  /** @type {any[]} */
  let drawn = [];
  actions.replaceWith = (/** @type {any[]} */ ...nodes) => { drawn = nodes; };
  __test.setContainerForTest({
    querySelector: () => null,
    querySelectorAll: (/** @type {string} */ sel) => (sel === `.pantry-product[data-product-key="${milk.key}"] > .pantry-product__row .pantry-product__actions` ? [actions] : []),
  });
  // Die gescopte Fassung aus lucide-scope.js, kurz: ersetzt unter `el`.
  const createIcons = Object.assign((/** @type {any} */ { el }) => {
    for (const node of [...el.querySelectorAll('i[data-lucide]')]) {
      const svg = node.ownerDocument.createElement('svg');
      svg.setAttribute('data-lucide', node.getAttribute('data-lucide'));
      node.replaceWith(svg);
    }
  }, { scoped: true });
  const g = /** @type {any} */ (globalThis);
  const before = { global: g.lucide, window: g.window.lucide };
  g.lucide = { createIcons };
  g.window.lucide = g.lucide;
  try {
    __test.refreshProductTotals(milk.batches[0], { speak: false });
    assert.equal(drawn.length, 1, 'die Bedienzone wird getauscht');
    const cart = byClass(drawn[0], 'pantry-row__cart')[0];
    assert.ok(cart, 'die Milch ist knapp, der Warenkorb steht da');
    assert.equal(cart.querySelectorAll('svg[data-lucide="shopping-cart"]').length, 1, 'mit seinem Zeichen');
    assert.equal(cart.querySelectorAll('i[data-lucide]').length, 0, 'kein leerer Platzhalter');
  } finally {
    g.lucide = before.global;
    g.window.lucide = before.window;
    __test.setContainerForTest(null);
  }
});

test('#1448: im Rueckgaengig-Fenster zaehlt die Produktzeile die geloeschte Charge nicht mit', () => {
  groupedPantry();
  const milk = __test.productSections(__test.state.items)[0].products[1];
  const el = __test.productEl(milk);
  const head = el.children[0];
  const total = byClass(head, 'pantry-product__total')[0];
  const where = byClass(head, 'pantry-product__where')[0];
  const slot = byClass(head, 'pantry-product__badges')[0];
  const key = milk.key;
  __test.setContainerForTest({
    querySelector: () => null,
    querySelectorAll: (sel) => {
      const prefix = `.pantry-product[data-product-key="${key}"] > .pantry-product__row `;
      if (sel === `${prefix}.pantry-product__total`) return [total];
      if (sel === `${prefix}.pantry-product__where`) return [where];
      if (sel === `${prefix}.pantry-product__badges`) return [slot];
      return [];
    },
  });
  try {
    // Die abgelaufene Kuehlschrank-Charge (1 l) wird weggewischt.
    const expired = __test.state.items[1];
    __test.pendingDeletes.add(expired.id);
    __test.refreshProductTotals(expired, { speak: false });
    assert.match(textOf(total), /"quantity":"2 /, 'nur noch die 2 l im Dachboden');
    assert.match(textOf(where), /pantry\.productBatches\{"count":1\}.*Dachboden/, 'eine Charge an einem Ort');
    assert.deepEqual(byClass(slot, 'pantry-badge').map(textOf), ['pantry.badgeLow'],
      'das Abgelaufen-Badge geht mit der Charge; 2 l gegen 4 bleiben knapp');

    // Rueckgaengig: alles zurueck.
    __test.pendingDeletes.delete(expired.id);
    __test.refreshProductTotals(expired, { speak: false });
    assert.match(textOf(total), /"quantity":"3 /);
    assert.match(textOf(where), /pantry\.productPlaces\{"count":2\}/);
    assert.deepEqual(byClass(slot, 'pantry-badge').map(textOf), ['pantry.badgeExpiredYesterday', 'pantry.badgeLow']);
  } finally {
    __test.pendingDeletes.clear();
  }

});

// --------------------------------------------------------
// Review of #2085: deleting a product without batches, the step path of the
// product total, and one chip per place
// --------------------------------------------------------

const { setPermissions, clearPermissions } = await import('../public/permissions.ts');

/** A container whose list and live region are real enough for renderList and announce. */
function pageStub({ stage = null, extra = {} } = {}) {
  const list = makeNode();
  list.querySelector = () => null;
  list.replaceChildren = (...kids) => { list.children = [...kids]; };
  const live = makeNode();
  const container = {
    list,
    live,
    querySelector: (sel) => {
      if (sel === '#pantry-list') return list;
      if (sel === '#pantry-live') return live;
      if (stage && sel === '.pantry-product[data-product-key="p13"]') return stage;
      return extra[sel] ?? null;
    },
    querySelectorAll: () => [],
  };
  __test.setContainerForTest(container);
  return container;
}

const productNames = () => __test.productSections(__test.state.items).flatMap((s) => s.products.map((p) => p.name));

test('#2085: the product without batches lies on a swipe stage and has a more button with "Delete"', async () => {
  groupedPantry();
  const tooth = __test.productSections(__test.state.items)[1].products[0];
  const el = __test.emptyProductEl(tooth);
  assert.match(el.className, /\bswipe-row\b/, 'the stage of a batch row');
  assert.match(el.className, /\bpantry-swipe\b/);
  assert.equal(el.dataset.swipeId, 'product-13', 'its own key space next to the batch ids');
  assert.match(el.innerHTML, /swipe-reveal swipe-reveal--delete swipe-reveal--trailing/, 'the delete panel at the row end');
  const row = el.children.at(-1);
  assert.match(row.className, /\bpantry-row\b/, 'the card the swipe moves (`.pantry-row`)');
  const [actions] = byClass(row, 'list-row__actions');
  assert.match(actions.innerHTML, /row-action row-action--more/, 'the more button of the component canon');
  assert.match(actions.innerHTML, /aria-label="common\.moreActionsNamed\{&quot;name&quot;:&quot;Zahnpasta&quot;\}"/, 'named with the object');
  assert.match(actions.innerHTML, /data-action="delete-product" data-id="13"/);
  assert.match(actions.innerHTML, /popover-menu__item--danger/);
  assert.equal(byClass(row, 'pantry-row__cart').length, 1, 'the cart stays');

  // pantry: read: no swipe, no menu; the cart follows shopping (Rule 8).
  setPermissions({ admin: false, modules: { pantry: 'read', shopping: 'write' }, widgets: {}, capabilities: {} });
  try {
    const ro = __test.emptyProductEl(tooth);
    assert.doesNotMatch(ro.className, /swipe-row/);
    assert.equal(ro.dataset.swipeId, undefined);
    assert.doesNotMatch(byClass(ro, 'list-row__actions')[0].innerHTML, /delete-product/);
    assert.equal(byClass(ro, 'pantry-row__cart').length, 1);
    __test.onListClick({ target: { closest: () => ({ dataset: { action: 'delete-product', id: '13' } }) } });
    assert.equal(__test.pendingProductDeletes.size, 0, 'the click handler refuses it at read too');
  } finally {
    clearPermissions();
  }
});

test('#2085: deleting a product without batches folds the row away, undo brings it back, only the commit calls the server', async () => {
  groupedPantry();
  const stage = makeNode();
  const page = pageStub({ stage });
  let pending = null;
  const deleted = [];
  globalThis.__undoStub = (opts) => { pending = opts; };
  globalThis.__apiStub = { delete: async (path) => { deleted.push(path); } };
  try {
    // Through the menu entry, as the list's click handler receives it.
    const entry = { dataset: { action: 'delete-product', id: '13' } };
    __test.onListClick({ target: { closest: (sel) => (sel === '[data-action]' ? entry : null) } });
    assert.ok(pending, 'the undo window opens');
    assert.equal(pending.message, 'pantry.deleted');
    assert.ok(__test.pendingProductDeletes.has(13));
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(stage.style.display, 'none', 'the row is gone at once');
    assert.deepEqual(productNames().includes('Zahnpasta'), false, 'a redraw in the window does not bring it back');
    assert.equal(__test.filterCounts().low, 1, 'an empty product in the window no longer counts as running low (#3815)');
    assert.deepEqual(deleted, [], 'nothing sent yet');

    // Undo: the row comes back, nothing was sent.
    pending.restore();
    assert.equal(stage.style.display, '', 'undo shows the row again');
    assert.equal(__test.pendingProductDeletes.size, 0);
    assert.ok(productNames().includes('Zahnpasta'));
    assert.deepEqual(deleted, []);

    // Again, through the swipe this time, and the window runs out: the commit.
    pending = null;
    const optionen = __test.wirePantrySwipe(makeNode());
    optionen.trailing.run({ dataset: { swipeId: 'product-13' } });
    assert.ok(pending, 'the swipe opens the same undo window');
    await pending.commit({ keepalive: false });
    assert.deepEqual(deleted, ['/pantry/products/13'], 'the commit calls the route');
    assert.equal(__test.state.products.some((p) => p.id === 13), false);
    assert.equal(__test.pendingProductDeletes.size, 0);
    assert.equal(byClass(page.list, 'pantry-product--empty').length, 0, 'the redraw after the commit has no Zahnpasta');
    assert.ok(byClass(page.list, 'pantry-product__toggle').length > 0, 'the rest of the list is drawn');

    // Counter-check: a batch's swipe id still deletes the batch, not a product.
    pending = null;
    optionen.trailing.run({ dataset: { swipeId: '5' } });
    assert.ok(pending);
    assert.ok(__test.pendingDeletes.has(5), 'the butter batch is in its undo window');
    assert.equal(__test.pendingProductDeletes.size, 0);
  } finally {
    __test.pendingDeletes.clear();
    __test.pendingProductDeletes.clear();
    delete globalThis.__undoStub;
  }
});

test('#1448 part 4: a product with recipe links says in its undo toast that the links go with it; undo keeps everything', async () => {
  groupedPantry();
  const stage = makeNode();
  pageStub({ stage: /** @type {any} */ (stage) });
  /** @type {any} */
  let pending = null;
  /** @type {string[]} */
  const deleted = [];
  const g = /** @type {any} */ (globalThis);
  g.__undoStub = (/** @type {any} */ opts) => { pending = opts; };
  g.__apiStub = { delete: async (/** @type {string} */ path) => { deleted.push(path); } };
  /** @type {any} */
  const toothpaste = __test.state.products.find((/** @type {any} */ p) => p.id === 13);
  assert.ok(toothpaste, 'the fixture has Zahnpasta without batches');
  try {
    // GET /pantry names the confirmed wordings of each product (match_count).
    toothpaste.match_count = 3;
    __test.removeProduct(toothpaste);
    assert.equal(pending.message, 'pantry.productDeletedWithLinks{"name":"Zahnpasta","count":3}',
      'the toast names the product and its recipe links (plural forms in the locale)');
    // Undo before the window ends: nothing reaches the server, so the links stay.
    pending.restore();
    assert.deepEqual(deleted, [], 'the delete (and with it the cascade) only runs on the commit');
    assert.equal(__test.pendingProductDeletes.size, 0);

    toothpaste.match_count = 1;
    __test.removeProduct(toothpaste);
    assert.equal(pending.message, 'pantry.productDeletedWithLinks{"name":"Zahnpasta","count":1}');
    pending.restore();

    // Counter-check: without links the plain sentence, as before.
    toothpaste.match_count = 0;
    __test.removeProduct(toothpaste);
    assert.equal(pending.message, 'pantry.deleted');
    pending.restore();
    delete toothpaste.match_count;
    __test.removeProduct(toothpaste);
    assert.equal(pending.message, 'pantry.deleted', 'an answer without the field (an older server) is the plain sentence too');
    pending.restore();
    assert.deepEqual(deleted, []);
  } finally {
    delete toothpaste.match_count;
    __test.pendingProductDeletes.clear();
    delete g.__undoStub;
  }
});

test('#2085: the server refuses a product that has batches again: the row comes back, the toast says why, the page reloads', async () => {
  groupedPantry();
  const stage = makeNode();
  pageStub({ stage });
  let pending = null;
  let reloaded = 0;
  globalThis.__undoStub = (opts) => { pending = opts; };
  globalThis.__apiStub = {
    get: async () => { reloaded += 1; return { data: __test.state.items, products: __test.state.products, locations: LOCS, categories: CATS }; },
  };
  const yuvomi = global.window.yuvomi;
  let toast = null;
  global.window.yuvomi = { showToast(message, tone) { toast = { message, tone }; } };
  try {
    __test.removeProduct(__test.state.products.find((p) => p.id === 13));
    pending.restore({ status: 409, data: { reason: 'pantry_product_has_batches', error: 'The product still has batches.' } });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(stage.style.display, '');
    assert.deepEqual(toast, { message: 'pantry.errorProductHasStock', tone: 'danger' }, 'in the language of the app, not the server text');
    assert.equal(reloaded, 1, 'the page reloads to show the new batch');

    // Counter-check: another failure says the general sentence and does not reload.
    __test.removeProduct(__test.state.products.find((p) => p.id === 13));
    pending.restore({ status: 500, data: { error: 'Boom' } });
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(toast, { message: 'common.unknownError', tone: 'danger' });
    assert.equal(reloaded, 1);
  } finally {
    global.window.yuvomi = yuvomi;
    __test.pendingProductDeletes.clear();
    delete globalThis.__undoStub;
  }
});

test('#2085: a step on a batch under an open product updates the product total and the live region says it', async () => {
  groupedPantry();
  __test.setQuantityDebounceMsForTest(5);
  const milk = __test.productSections(__test.state.items)[0].products[1];
  __test.expandedProducts.add(milk.key);
  const el = __test.productEl(milk);
  const head = el.children[0];
  const total = byClass(head, 'pantry-product__total')[0];
  const where = byClass(head, 'pantry-product__where')[0];
  const slot = byClass(head, 'pantry-product__badges')[0];
  assert.match(textOf(total), /"quantity":"3 /, 'before: 2 l + 1 l');
  const live = makeNode();
  __test.setContainerForTest({
    querySelector: (sel) => (sel === '#pantry-live' ? live : null),
    querySelectorAll: (sel) => {
      const prefix = `.pantry-product[data-product-key="${milk.key}"] > .pantry-product__row `;
      if (sel === `${prefix}.pantry-product__total`) return [total];
      if (sel === `${prefix}.pantry-product__where`) return [where];
      if (sel === `${prefix}.pantry-product__badges`) return [slot];
      return [];
    },
  });
  globalThis.__apiStub = { patch: async (_path, body) => ({ data: { quantity: body.quantity } }) };
  try {
    // "+" on the 2 l in the Dachboden: litres step by 0.5.
    const { row } = makeRow(0.5);
    const dachboden = __test.state.items.find((i) => i.id === 1);
    __test.adjustQuantity(dachboden, +1, row);
    assert.match(textOf(total), /"quantity":"3[.,]5 /, 'the product row shows the new total at once');
    assert.match(live.textContent, /^Milch: .*2[.,]5 .*, pantry\.productTotal\{"quantity":"3[.,]5 /,
      'the live region says the batch and the new total');
    await settled();
  } finally {
    __test.expandedProducts.clear();
    __test.setQuantityDebounceMsForTest(null);
  }
});

test('#2085: one chip per place that holds a batch, in the order of the places, single-select with the status chips', () => {
  groupedPantry();
  __test.state.locations = [...LOCS, { id: 4, name: 'Keller', icon: 'warehouse' }];
  const chips = __test.placeChips(__test.state.items);
  assert.deepEqual(chips.map((c) => [c.id, c.label, c.count]), [
    ['place:1', 'Garage', 2], ['place:2', 'Dachboden', 1], ['place:3', 'Speisekammer', 2],
  ], 'Keller holds nothing and gets no chip; the rest in the order of the places');
  assert.equal(chips[0].icon, 'map-pin', 'a place without an icon gets the pin');

  // The bar: the same filter-chip markup as the status chips, aria-pressed on each, one pressed.
  const bar = litDocument.createElement('div');
  __test.setContainerForTest({ querySelector: (sel) => (sel === '#pantry-filters' ? bar : null), querySelectorAll: () => [] });
  __test.state.filter = 'place:3';
  const { wasReset } = __test.renderFilters();
  assert.equal(wasReset, false);
  assert.equal(bar.hidden, false);
  const buttons = bar.innerHTML.match(/<button[^>]*>/g);
  const pressed = buttons.filter((b) => /aria-pressed="true"/.test(b));
  assert.equal(pressed.length, 1, 'single-select: one chip pressed');
  assert.match(pressed[0], /class="filter-chip filter-chip--sm filter-chip--active"\s+data-filter="place:3"/);
  assert.ok(buttons.some((b) => /data-filter="expired" aria-pressed="false"/.test(b)), 'the status chips stay, unpressed');
  assert.ok(buttons.every((b) => /class="filter-chip filter-chip--sm/.test(b)), 'every chip is a filter-chip');
  assert.deepEqual(buttons.map((b) => b.match(/data-filter="([^"]+)"/)[1]),
    ['all', 'expired', 'low', 'place:1', 'place:2', 'place:3'], 'status chips first, then the places');
  assert.match(nodesMarkup([...bar.childNodes]), /<span>Speisekammer<\/span>\s*<span class="filter-chip__count">2<\/span>/);

  // A place that loses its last batch drops its chip and the filter falls back to All.
  __test.state.filter = 'place:2';
  __test.state.items = __test.state.items.filter((i) => i.id !== 1);
  assert.equal(__test.renderFilters().wasReset, true);
  assert.equal(__test.state.filter, 'all');

  // A household with a single place still sees its one place chip, as asked on #2085.
  __test.state.items = __test.state.items.filter((i) => i.location_id === 1);
  assert.deepEqual(__test.placeChips(__test.state.items).map((c) => [c.id, c.count]), [['place:1', 2]]);
  // Counter-check: a batch without a place gives no chip.
  __test.state.items = [batch(9, 12, { name: 'Butter' })];
  assert.deepEqual(__test.placeChips(__test.state.items), []);
});

test('A step keeps the meta line of a batch: the product total gets a separator only behind another part', () => {
  for (const [filter, expires, line] of /** @type {const} */ ([
    ['place:1', null, /^ · pantry\.productTotal/],
    ['place:1', '2027-01-01', /^ · pantry\.bestBefore.* · pantry\.productTotal/],
  ])) {
    groupedPantry();
    __test.state.filter = filter;
    const milk = __test.state.items[1];
    milk.expires_on = expires;
    const el = __test.rowEl(milk, __test.rowOptions(milk));
    const where = byClass(el, 'pantry-row__where')[0];
    const before = textOf(where);
    assert.match(before, line, 'as drawn');
    const total = byClass(el, 'pantry-row__total')[0];
    __test.setContainerForTest({
      querySelector: () => null,
      querySelectorAll: (/** @type {string} */ sel) => (sel.endsWith('.pantry-row__total') ? [total] : []),
    });
    try {
      __test.refreshProductTotals(milk, { speak: false });
      assert.equal(textOf(where), before, `${filter}, best before ${expires}: nothing moved, so the line reads the same`);
    } finally {
      __test.setContainerForTest(null);
    }
  }
});

test('#2085: a place chip lists the batches there, flat, by name, with the product total; the search narrows it', () => {
  groupedPantry();
  __test.state.filter = 'place:1';
  assert.deepEqual(__test.visibleItems().map((i) => i.id), [2, 5], 'Garage: one milk batch and the butter');
  assert.deepEqual(__test.flatItems(__test.visibleItems()).map((i) => i.id), [5, 2], 'by name: Butter before Milch');

  const page = pageStub();
  __test.renderList();
  const groups = page.list.children.filter((c) => hasClass(c, 'pantry-group'));
  assert.equal(groups.length, 1, 'one flat section');
  assert.equal(byClass(groups[0], 'list-group__title').length, 0);
  const rows = byClass(groups[0], 'pantry-row');
  assert.deepEqual(rows.map((r) => r.dataset.id), ['5', '2']);
  assert.equal(byClass(groups[0], 'pantry-row__place').length, 0, 'the chip names the place, the rows do not repeat it');
  assert.match(textOf(byClass(rows[1], 'pantry-row__total')[0]), /pantry\.productTotal\{"quantity":"3 /, 'milk says its total: 2 l more are elsewhere');
  assert.equal(byClass(groups[0], 'pantry-product--empty').length, 0, 'a product without batches is in no place');
  assert.equal(page.live.textContent, 'pantry.resultCount{"count":2}');

  // Search and chip together: both apply.
  __test.state.query = 'milch';
  assert.deepEqual(__test.visibleItems().map((i) => i.id), [2]);
  __test.state.query = 'passata';
  assert.deepEqual(__test.visibleItems().map((i) => i.id), [], 'passata is in the Speisekammer, not here');
  __test.state.query = '';

  // Counter-check: the status chips are untouched by the place logic.
  __test.state.filter = 'expired';
  assert.deepEqual(__test.visibleItems().map((i) => i.id), [2]);
  __test.state.filter = 'all';
  assert.equal(__test.visibleItems().length, 5);
});

test('#2085: renderList keeps the scroll position of the chip row, so the active place chip stays in view', () => {
  groupedPantry();
  const chipRow = makeNode();
  chipRow.scrollLeft = 558;
  const list = makeNode();
  list.querySelector = (sel) => (sel === ':scope > #pantry-filters' ? chipRow : null);
  // As in a browser: taking the row out and putting it back resets its scroll.
  list.replaceChildren = (...kids) => { list.children = [...kids]; if (kids.includes(chipRow)) chipRow.scrollLeft = 0; };
  __test.setContainerForTest({ querySelector: (sel) => (sel === '#pantry-list' ? list : null), querySelectorAll: () => [] });
  __test.state.filter = 'place:2';
  __test.renderList();
  assert.equal(list.children[0], chipRow);
  assert.equal(chipRow.scrollLeft, 558, 'where renderFilters() scrolled the active chip to');
});

// --------------------------------------------------------
// #1448 Schritt 3: das Minimum am Produkt, knapp und leer ueber die Summe
// --------------------------------------------------------

test('#1448/3: eine einzelne Charge sagt "Fast leer", wenn ihr PRODUKT knapp ist, mit Warenkorb', () => {
  groupedPantry();
  // Butter: eine Charge (1), Produkt-Minimum 1 -> knapp.
  __test.state.products[2].min_quantity = 1;
  __test.state.items[4].min_quantity = 1;
  const butter = __test.productSections(__test.state.items)[0].products[0];
  const el = __test.productEl(butter);
  assert.deepEqual(byClass(el, 'pantry-badge').map(textOf), ['pantry.badgeLow']);
  const [cart] = byClass(el, 'pantry-row__cart');
  assert.equal(cart.dataset.action, 'to-shopping', 'die eigene Zeile des Produkts: der Warenkorb der Charge wie bisher');
  // Gegenprobe: Minimum weg, nichts mehr.
  __test.state.products[2].min_quantity = null;
  __test.state.items[4].min_quantity = null;
  const calm = __test.productEl(__test.productSections(__test.state.items)[0].products[0]);
  assert.equal(byClass(calm, 'pantry-badge').length, 0);
  assert.equal(byClass(calm, 'pantry-row__cart').length, 0);
});

test('#1448/3: Milch 1 l + 1 l + 2 l bei Minimum 5 ist knapp; jede Charge fuer sich bleibt ohne "Fast leer"', () => {
  groupedPantry();
  __test.state.products[0].min_quantity = 5;
  __test.state.items = __test.state.items.filter((i) => i.product_id !== 10).concat([
    batch(21, 10, { name: 'Milch', unit: 'l', quantity: 1, category: 'Milchprodukte', location_id: 1, location_name: 'Garage', min_quantity: 5 }),
    batch(22, 10, { name: 'Milch', unit: 'l', quantity: 1, category: 'Milchprodukte', location_id: 1, location_name: 'Garage', min_quantity: 5 }),
    batch(23, 10, { name: 'Milch', unit: 'l', quantity: 2, category: 'Milchprodukte', location_id: 2, location_name: 'Dachboden', min_quantity: 5 }),
  ]);
  const milk = __test.productSections(__test.state.items)[0].products.find((p) => p.name === 'Milch');
  assert.deepEqual({ total: milk.stock.total, low: milk.stock.low }, { total: 4, low: true });
  const el = __test.productEl(milk);
  const head = el.children[0];
  assert.deepEqual(byClass(head, 'pantry-badge').map(textOf), ['pantry.badgeLow']);
  const region = byClass(el, 'pantry-batches')[0];
  for (const wrap of region.children) {
    assert.equal(byClass(wrap, 'pantry-badge').length, 0, 'keine Charge sagt "Fast leer"');
    assert.equal(byClass(wrap, 'pantry-row__cart').length, 0);
  }

  // Der Warenkorb des Produkts schickt das Produkt mit seiner Fehlmenge: 5 - 4 = 1 l.
  const entry = __test.shoppingEntry(milk);
  assert.equal(entry.pantry_product_id, 10);
  assert.equal(entry.pantry_item_id, undefined);
  assert.match(entry.quantity, /^1 /);
  // Ein Produkt mit einer Charge geht ueber die Charge, wie ihr eigener Warenkorb.
  __test.state.products[2].min_quantity = 2;
  __test.state.items.find((i) => i.id === 5).min_quantity = 2;
  const butter = __test.productSections(__test.state.items)[0].products.find((p) => p.name === 'Butter');
  const butterEntry = __test.shoppingEntry(butter);
  assert.equal(butterEntry.pantry_item_id, 5);
  assert.equal(butterEntry.pantry_product_id, undefined);
  assert.match(butterEntry.quantity, /^1 /, '2 - 1');
});

test('#2118: ein leeres Produkt ohne Minimum steht schlicht da - kein "Leer", kein Warenkorb, kein Zaehler', () => {
  // Review of #2118, point 3: a product without batches and without a minimum
  // tells nobody that something is missing. It stays listed (and deletable),
  // without the badge, the tint and the cart, and counts in no chip.
  for (const min of [null, 0]) {
    groupedPantry();
    __test.state.products[3].min_quantity = min;
    const tooth = __test.productSections(__test.state.items)[1].products[0];
    assert.equal(tooth.stock.out, false, `min ${min}: nicht leer`);
    assert.equal(tooth.stock.low, false);
    const el = __test.productEl(tooth);
    assert.doesNotMatch(el.children[0].className, /\bpantry-row--out\b/, `min ${min}: keine Leer-Toenung`);
    assert.equal(byClass(el, 'pantry-badge').length, 0, `min ${min}: kein Badge`);
    assert.match(textOf(byClass(el, 'pantry-row__quantity')[0]), /^0 /, 'die 0 in seiner Einheit bleibt');
    // hasPantryMinimum(): a minimum of 0 is none, so no "min. 0" either.
    assert.equal(byClass(el, 'pantry-product__min').length, 0, `min ${min}: kein Minimum in der Metazeile`);
    assert.deepEqual(byClass(el, 'pantry-row__meta')[0].children.map((c) => c.className), ['pantry-row__quantity', 'pantry-row__badges']);
    assert.equal(byClass(el, 'pantry-row__cart').length, 0, `min ${min}: kein Warenkorb`);
    assert.match(el.className, /\bswipe-row\b/, 'loeschbar bleibt es (#2085)');
    assert.equal(byClass(el, 'pantry-product__actions').length, 1, 'die Aktionszone traegt den Mehr-Knopf');
    assert.equal(__test.filterCounts().low, 1, `min ${min}: "Fast leer" zaehlt nur die Milch`);
    assert.deepEqual(__test.lowProducts().map((p) => p.name), ['Milch']);
  }
  // With a minimum above 0 it is out again: the badge and the cart are back.
  groupedPantry();
  const tooth = __test.productSections(__test.state.items)[1].products[0];
  const el = __test.productEl(tooth);
  assert.equal(textOf(byClass(el, 'pantry-badge')[0]), 'pantry.badgeOut');
  assert.equal(byClass(el, 'pantry-row__cart').length, 1);
  assert.equal(__test.filterCounts().low, 2);
});

test('#1448/3: der Chip "Fast leer" listet PRODUKTE, die Pille schickt je Produkt eine Zeile', () => {
  groupedPantry();
  // Milch knapp (3 gegen 4), Zahnpasta leer; Passata und Butter ohne Minimum.
  const counts = __test.filterCounts();
  assert.equal(counts.low, 2, 'zwei Produkte, nicht die zwei Milch-Chargen plus Zahnpasta');
  assert.equal(counts.expired, 1, 'abgelaufen zaehlt weiter Chargen');

  const list = makeNode();
  list.querySelector = () => null;
  list.replaceChildren = (...kids) => { list.children = [...kids]; };
  __test.setContainerForTest({ querySelector: (sel) => (sel === '#pantry-list' ? list : null), querySelectorAll: () => [] });
  __test.state.filter = 'low';
  __test.renderList();
  const flat = list.children.filter((c) => hasClass(c, 'pantry-group'));
  assert.equal(flat.length, 1, 'ein flacher Abschnitt');
  assert.equal(byClass(flat[0], 'list-group__title').length, 0, 'ohne Ueberschrift');
  const rows = flat[0].children[0].children;
  assert.deepEqual(rows.map((r) => r.dataset.productKey), ['p13', 'p10'], 'leer zuerst, dann der kleinste Anteil am Minimum');
  assert.equal(byClass(rows[1], 'pantry-product__toggle').length, 1, 'Milch als Produktzeile mit ihren Chargen');
  for (const wrap of byClass(rows[1], 'pantry-batches')[0].children) {
    assert.match(wrap.children.at(-1).className, /pantry-row--batch/, 'die Chargen bleiben Chargen-Zeilen');
  }
  assert.ok(hasClass(rows[0], 'pantry-product--empty'), 'Zahnpasta ist dabei, als leeres Produkt');

  // Ein Schritt in einer Charge unter dem Produkt zeichnet sie als Charge neu.
  assert.equal(__test.rowOptions(__test.state.items[0]).batch, true);

  // Die Sammelaktion: eine Zeile je Produkt, mit der Fehlmenge des Produkts.
  const entries = __test.lowProducts().map(__test.shoppingEntry);
  assert.deepEqual(entries.map((e) => e.pantry_product_id), [13, 10]);
  assert.match(entries[1].quantity, /^1 /, '4 - 3 = 1 l fuer die Milch, einmal');
});

test('the bulk pill stands for the "low" products and leaves when no subset is left', () => {
  groupedPantry();
  const list = makeNode();
  list.querySelector = () => null;
  list.replaceChildren = (...kids) => { list.children = [...kids]; };
  __test.setContainerForTest({ querySelector: (sel) => (sel === '#pantry-list' ? list : null), querySelectorAll: () => [] });
  // The shell's pill layer: what the page puts there is what the user sees.
  const layer = makeNode();
  /** @type {any[][]} */
  const painted = [];
  layer.replaceChildren = (...kids) => { painted.push(kids); layer.children = kids; };
  const getElementById = global.document.getElementById;
  global.document.getElementById = /** @type {any} */ ((/** @type {string} */ id) => (id === 'bulk-pill-layer' ? layer : null));
  try {
    __test.state.filter = 'low';
    __test.renderList();
    assert.equal(layer.children.length, 1, 'two products are low: the pill stands');
    assert.equal(textOf(byClass(layer, 'list-bulkbar__action-count')[0]), '2', 'the capsule carries the number: on a narrow pill the subject is gone');

    // No subset: the pill goes, also where the user may write to the shopping list.
    __test.state.filter = 'all';
    __test.renderList();
    assert.deepEqual(painted.at(-1), [], 'the layer is emptied, not painted with a pill for 0 products');
    assert.equal(layer.children.length, 0);
  } finally {
    global.document.getElementById = getElementById;
    __test.state.filter = 'all';
  }
});

test('#1448/3: der Dialog zeigt das Minimum des Produkts und schickt es nur, wenn es geaendert wurde', async () => {
  groupedPantry();
  const fields = {};
  const panel = {
    querySelector: (sel) => {
      fields[sel] ??= { value: '', dataset: {}, disabled: false, addEventListener() {} };
      return fields[sel];
    },
  };
  const opened = [];
  globalThis.__openModal = (opts) => { opened.push(opts); };
  const sent = [];
  globalThis.__apiStub = {
    put: async (path, body) => { sent.push({ path, body }); return { data: __test.state.items[1] }; },
    post: async (path, body) => { sent.push({ path, body }); return { data: { id: 99 } }; },
    get: async () => ({ data: __test.state.items, products: __test.state.products, locations: LOCS, categories: CATS }),
  };
  const yuvomi = global.window.yuvomi;
  global.window.yuvomi = { showToast() {} };
  try {
    const row = { dataset: { id: '2' } };
    const editBtn = { dataset: { action: 'edit' }, closest: (sel) => (sel === '.pantry-row[data-id]' ? row : null) };
    __test.onListClick({ target: { closest: (sel) => (sel === '[data-action]' ? editBtn : null) } });
    opened[0].onSave(panel);
    assert.equal(fields['#pantry-min'].value, '4', 'das Minimum des Produkts');
    fields['#pantry-name'].value = 'Milch';
    await __test.saveItem(panel, 'edit', __test.state.items[1]);
    assert.equal('min_quantity' in sent[0].body, false, 'unveraendert: nicht geschickt, das Produkt behaelt seines');

    fields['#pantry-min'].value = '6';
    await __test.saveItem(panel, 'edit', __test.state.items[1]);
    assert.equal(sent[1].body.min_quantity, 6, 'geaendert: geschickt, fuer das ganze Produkt');
    fields['#pantry-min'].value = '';
    await __test.saveItem(panel, 'edit', __test.state.items[1]);
    assert.equal(sent[2].body.min_quantity, null, 'geleert: geloescht');

    // Neu angelegt: das leere Feld schickt nichts, eine Zahl setzt es.
    __test.openItemModal('create');
    const createFields = {};
    const createPanel = { querySelector: (sel) => { createFields[sel] ??= { value: '', dataset: {}, addEventListener() {} }; return createFields[sel]; } };
    opened.at(-1).onSave(createPanel);
    createFields['#pantry-name'].value = 'Milch';
    await __test.saveItem(createPanel, 'create', null);
    assert.equal('min_quantity' in sent.at(-1).body, false, 'eine neue Charge ueberschreibt das Minimum ihres Produkts nicht');
  } finally {
    global.window.yuvomi = yuvomi;
    delete globalThis.__apiStub;
  }
});

test('#1448/3: "Fast leer" ordnet nach dem Anteil am Minimum, nicht nach der rohen Menge', () => {
  resetPantry();
  __test.state.todayKey = '2026-10-19';
  __test.state.products = [
    { id: 1, name: 'Reis', unit: 'kg', category: 'Sonstiges', min_quantity: 10 },     // 2 von 10: 0,2
    { id: 2, name: 'Olivenoel', unit: 'bottle', category: 'Sonstiges', min_quantity: 1 }, // 1 von 1: 1
    { id: 3, name: 'Passata', unit: 'can', category: 'Sonstiges', min_quantity: 4 },  // 3 von 4: 0,75
    { id: 4, name: 'Mehl', unit: 'kg', category: 'Sonstiges', min_quantity: 5 },      // 1 von 5: 0,2, Name vor Reis
    { id: 5, name: 'Salz', unit: 'pcs', category: 'Sonstiges', min_quantity: 2 },     // leer, mit Minimum
    { id: 6, name: 'Pfeffer', unit: 'pcs', category: 'Sonstiges', min_quantity: null }, // leer, ohne Minimum: nicht dabei (#2118)
  ];
  __test.state.items = [
    { id: 11, product_id: 1, name: 'Reis', unit: 'kg', quantity: 2, min_quantity: 10, category: 'Sonstiges' },
    { id: 12, product_id: 2, name: 'Olivenoel', unit: 'bottle', quantity: 1, min_quantity: 1, category: 'Sonstiges' },
    { id: 13, product_id: 3, name: 'Passata', unit: 'can', quantity: 3, min_quantity: 4, category: 'Sonstiges' },
    { id: 14, product_id: 4, name: 'Mehl', unit: 'kg', quantity: 1, min_quantity: 5, category: 'Sonstiges' },
  ];
  __test.state.filter = 'low';
  assert.deepEqual(__test.lowProducts().map((p) => p.name), ['Salz', 'Mehl', 'Reis', 'Passata', 'Olivenoel'],
    'leer zuerst, dann 0,2 (gleich: nach Namen), 0,75, 1 - nach roher Menge stuende das Oel (1) vor dem Reis (2)');
});

test('#2118: a flat list builds the product stock once per render, not once per row', () => {
  groupedPantry();
  // rowOptions() reads the stock the caller passes in, and builds its own only without one.
  const marker = new Map([['p12', { out: false, low: true, total: 1, min: 9 }]]);
  const butter = __test.state.items.find((i) => i.id === 5);
  assert.equal(__test.rowOptions(butter, undefined, marker).stock, marker.get('p12'), 'the map passed in is read');
  assert.equal(__test.rowOptions(butter).stock.low, false, 'without one it builds its own, as before');

  // The render: n products with one batch each in one place, under its chip.
  // productStock() filters the batches once per call, so the number of
  // filter() calls on the batches must not grow with the rows.
  const filterCalls = (n) => {
    resetPantry();
    __test.state.todayKey = '2026-10-19';
    __test.state.locations = LOCS;
    __test.state.categories = CATS;
    __test.state.products = Array.from({ length: n }, (_, i) => ({ id: 100 + i, name: `P${i}`, unit: 'pcs', category: 'Sonstiges', min_quantity: null }));
    const items = Array.from({ length: n }, (_, i) => batch(200 + i, 100 + i, { name: `P${i}`, location_id: 1, location_name: 'Garage' }));
    const list = makeNode();
    list.querySelector = () => null;
    list.replaceChildren = (...kids) => { list.children = [...kids]; };
    __test.setContainerForTest({ querySelector: (sel) => (sel === '#pantry-list' ? list : null), querySelectorAll: () => [] });
    __test.state.filter = 'place:1';
    let calls = 0;
    __test.state.items = new Proxy(items, {
      get(target, key, receiver) {
        if (key === 'filter') calls += 1;
        return Reflect.get(target, key, receiver);
      },
    });
    try {
      __test.renderList();
      assert.equal(list.children.length > 0, true, 'the place lists its batches');
    } finally {
      __test.state.items = items;
    }
    return calls;
  };
  assert.equal(filterCalls(8), filterCalls(2), 'eight rows cost what two cost: one pass per render');
});

// --------------------------------------------------------
// #1891: take an amount from a batch, in the item dialog
// --------------------------------------------------------

/** The stubs read globals; untyped on purpose, like the API answers they stand for. */
const G = /** @type {any} */ (globalThis);
/** The page's test handle, untyped: its state holds plain API rows. */
const P = /** @type {any} */ (__test);

/**
 * A dialog panel whose fields are plain objects; listeners are kept per selector and event.
 * @param {Record<string, string>} [values]
 */
function takePanel(values = {}) {
  /** @type {Record<string, any>} */
  const fields = {};
  /** @type {Record<string, any>} */
  const on = {};
  const panel = {
    /** @param {string} sel */
    querySelector: (sel) => {
      fields[sel] ??= {
        value: values[sel] ?? '', dataset: {}, hidden: false, disabled: false, textContent: '',
        /** @param {string} type @param {Function} fn */
        addEventListener(type, fn) { on[`${sel} ${type}`] = fn; },
      };
      return fields[sel];
    },
    querySelectorAll: () => [],
  };
  return { panel, fields, on };
}

/** The open product "Milch" (2 l Dachboden + 1 l Garage) on a stub page with its live region. */
function takeStage() {
  groupedPantry();
  const milk = /** @type {any} */ (__test.productSections(__test.state.items)[0].products[1]);
  __test.expandedProducts.add(milk.key);
  const el = __test.productEl(milk);
  const head = el.children[0];
  const total = byClass(head, 'pantry-product__total')[0];
  const live = makeNode();
  const { row, quantityEl } = makeRow(0.5);
  const totalSelector = `.pantry-product[data-product-key="${milk.key}"] > .pantry-product__row .pantry-product__total`;
  __test.setContainerForTest({
    /** @param {string} sel */
    querySelector: (sel) => {
      if (sel === '#pantry-live') return live;
      if (sel === '.pantry-row[data-id="1"]') return row;
      return null;
    },
    /** @param {string} sel */
    querySelectorAll: (sel) => (sel === totalSelector ? [total] : []),
  });
  return { milk, total, live, quantityEl };
}

/** @param {number} id */
const itemOf = (id) => P.state.items.find((/** @type {any} */ i) => i.id === id);

/**
 * What openModal() hands the take dialog (#3059): its own handle. `close` is
 * recorded, so a suite sees that the answer closes this dialog through it.
 * @param {any[]} [closed]
 */
function takeHandle(closed = []) {
  return {
    signal: new AbortController().signal,
    isOpen: () => true,
    close: async (/** @type {any} */ opts) => { closed.push(opts); return true; },
  };
}

/** The module mark of utils/toast-show.ts: the loader's stub re-exports this very module (only showToast is a stand-in). */
const toastShow = await import('../public/utils/toast-show.ts');

test('#1891: the item dialog has "Take an amount" under quantity and unit for a batch with stock, not for an empty one or a new item', () => {
  resetPantry();
  /** @type {any[]} */
  const opened = [];
  G.__openModal = (/** @type {any} */ opts) => { opened.push(opts); };
  try {
    P.state.items = [rice(2), rice(0, { id: 6 })];
    P.openItemModal('edit', P.state.items[0]);
    const html = mountedMarkup(opened[0]);
    assert.match(html, /<button type="button" class="btn btn--secondary btn--sm pantry-form__take" id="pantry-take">/);
    assert.match(html, /pantry\.takeAmount/);
    assert.ok(html.indexOf('id="pantry-take"') > html.indexOf('id="pantry-unit"'), 'under quantity and unit');
    assert.ok(html.indexOf('id="pantry-take"') < html.indexOf('id="pantry-location"'), 'before the place');
    P.openItemModal('edit', P.state.items[1]);
    assert.doesNotMatch(mountedMarkup(opened[1]), /pantry-take/, 'nothing to take from an empty batch');
    P.openItemModal('create');
    assert.doesNotMatch(mountedMarkup(opened[2]), /pantry-take/, 'a new item has nothing yet');
    // A step still in its debounce window counts: 0 shown, no take.
    P.intents.set(5, { quantity: 0, seq: 1, timer: null, flush: () => {} });
    P.openItemModal('edit', P.state.items[0]);
    assert.doesNotMatch(mountedMarkup(opened[3]), /pantry-take/);
  } finally {
    delete G.__openModal;
    resetPantry();
  }
});

test('#1891: "Take an amount" closes the item dialog (asking about changes), waits for its focus, then opens the take dialog', async () => {
  resetPantry();
  P.state.items = [rice(250, { name: 'Butter', unit: 'g' })];
  /** @type {string[]} */
  const steps = [];
  /** @type {any[]} */
  const opened = [];
  G.__openModal = (/** @type {any} */ opts) => { steps.push('open'); opened.push(opts); };
  let answer = false;
  G.__closeModal = (/** @type {any} */ opts) => { steps.push(`close${opts?.force ? ' force' : ''}`); return answer; };
  G.__whenModalClosed = async () => { steps.push('closed'); };
  try {
    P.openItemModal('edit', P.state.items[0]);
    const { panel, on } = takePanel();
    opened[0].onSave(panel);
    steps.length = 0;
    // Discarding the changes declined: the item dialog stays, nothing else opens.
    await on['#pantry-take click']();
    await settled();
    assert.deepEqual(steps, ['close'], 'closed without force, so the dirty guard asks');
    answer = true;
    steps.length = 0;
    await on['#pantry-take click']();
    await settled();
    assert.deepEqual(steps, ['close', 'closed', 'open'], 'the take dialog opens once the item dialog is gone');
    const take = opened.at(-1);
    assert.equal(take.title, 'pantry.takeTitle{"name":"Butter"}');
    const takeHtml = mountedMarkup(take);
    assert.match(takeHtml, /<form id="pantry-take-form" novalidate>/);
    assert.match(takeHtml, /id="pantry-take-amount"/);
    assert.match(takeHtml, /type="text"/, 'text, not type="number": the browser would decide the separator');
    assert.doesNotMatch(takeHtml, /type="number"/);
    assert.match(takeHtml, /inputmode="decimal"/);
    assert.match(takeHtml, /autocomplete="off"/);
    assert.match(takeHtml, / required/);
    assert.match(takeHtml, /aria-label="pantry\.takeLabel"/, 'the field is named like its row');
    assert.match(takeHtml, /aria-describedby="pantry-take-stock pantry-take-more pantry-take-amount-suffix"/,
      'the stock, the warning and the unit describe the field');
    assert.match(takeHtml, /<label class="form-row__label" for="pantry-take-amount">pantry\.takeLabel<\/label>/);
    assert.match(takeHtml, /id="pantry-take-stock">pantry\.takeInStock\{"quantity":"250 /, 'what is there, in the unit of the batch');
    assert.match(takeHtml, /id="pantry-take-amount-suffix">/);
    assert.match(takeHtml, /role="status" hidden><\/p>/, 'the warning is a status line, hidden until needed');
    assert.match(takeHtml, /type="submit" class="btn btn--primary" id="pantry-take-submit">pantry\.takeSubmit</);
    assert.match(takeHtml, /class="btn btn--secondary" data-action="close-modal">common\.cancel</);
  } finally {
    delete G.__openModal;
    delete G.__closeModal;
    delete G.__whenModalClosed;
    resetPantry();
  }
});

test('#1891: taking 0.5 l sends the amount, the row and the product total follow, the live region says it, the toast undoes it', async () => {
  const { total, live, quantityEl } = takeStage();
  /** @type {any[]} */
  const sent = [];
  /** @type {any[]} */
  const toasts = [];
  G.__apiStub = {
    post: async (/** @type {string} */ path, /** @type {any} */ body) => {
      sent.push([path, body]);
      const dachboden = itemOf(1);
      if (path.endsWith('/take')) {
        // The user moves to another module while the take runs: its receipt keeps the mark from before.
        toastShow.endModuleFeedback();
        return { data: { data: { ...dachboden, quantity: dachboden.quantity - body.amount }, taken: body.amount }, replayed: false };
      }
      return { data: { ...dachboden, quantity: dachboden.quantity + body.amount } };
    },
  };
  /** @type {any[]} */
  const closed = [];
  /** @type {any[]} */
  const closedShared = [];
  G.__closeModal = (/** @type {any} */ opts) => { closedShared.push(opts); return true; };
  G.window.yuvomi = {
    showToast: (/** @type {string} */ msg, /** @type {string} */ type, /** @type {number} */ _duration, /** @type {any} */ action, /** @type {any} */ opts) => {
      toasts.push({ msg, type, action, opts });
      return true;
    },
  };
  const scopeBefore = toastShow.feedbackScope();
  const hadQueryAll = 'querySelectorAll' in G.document;
  G.document.querySelectorAll ??= () => [];
  try {
    /** @type {any[]} */
    const opened = [];
    G.__openModal = (/** @type {any} */ opts) => { opened.push(opts); return takeHandle(closed); };
    P.openTakeModal(itemOf(1));
    const { panel, fields, on } = takePanel({ '#pantry-take-amount': '0.5' });
    opened[0].onSave(panel);
    await on['#pantry-take-form submit']({ preventDefault() {} });
    await settled();

    assert.deepEqual(sent, [['/pantry/1/take', { amount: 0.5 }]], 'the amount, not the new quantity');
    assert.deepEqual(closed, [{ force: true }], 'the dialog closes through its own handle: only the dialog the request came from');
    assert.deepEqual(closedShared, [], 'never through closeModal(), which would close whatever dialog is open');
    assert.equal(itemOf(1).quantity, 1.5);
    assert.match(quantityEl.textContent, /1[.,]5/, 'the row shows what the server answered');
    assert.match(textOf(total), /"quantity":"2[.,]5 /, 'the product row says the new total');
    assert.match(live.textContent, /^Milch: .*1[.,]5 .*, pantry\.productTotal\{"quantity":"2[.,]5 /,
      'the live region says it like a step');
    assert.equal(fields['#pantry-take-submit'].disabled, true, 'no second take from the same dialog');

    const toast = toasts.at(-1);
    assert.match(toast.msg, /^pantry\.taken\{"name":"Milch","quantity":"0[.,]5 /);
    assert.equal(typeof toast.action, 'function', 'the toast carries undo');
    assert.notEqual(toastShow.feedbackScope(), scopeBefore, 'the module changed during the request');
    assert.equal(toast.opts.scope, scopeBefore, 'the mark from before the request: no receipt in the next module');
    await toast.action();
    assert.deepEqual(sent.at(-1), ['/pantry/1/take/undo', { amount: 0.5 }], 'undo puts back what was taken');
    assert.equal(itemOf(1).quantity, 2);
    assert.match(textOf(total), /"quantity":"3 /);
  } finally {
    delete G.__openModal;
    delete G.__closeModal;
    if (!hadQueryAll) delete G.document.querySelectorAll;
    G.window.yuvomi = {};
    __test.expandedProducts.clear();
    resetPantry();
  }
});

test('#1891: more than is in stock is said before the tap, and after it the toast says the batch is used up', async () => {
  takeStage();
  /** @type {any[]} */
  const toasts = [];
  /** @type {any[]} */
  const sent = [];
  G.__apiStub = {
    post: async (/** @type {string} */ path, /** @type {any} */ body) => {
      sent.push([path, body]);
      return path.endsWith('/take')
        ? { data: { data: { ...itemOf(1), quantity: 0 }, taken: 2 }, replayed: false }
        : { data: { ...itemOf(1), quantity: 2 } };
    },
  };
  G.__closeModal = () => true;
  G.window.yuvomi = {
    showToast: (/** @type {string} */ msg, /** @type {string} */ _type, /** @type {number} */ _duration, /** @type {any} */ action) => {
      toasts.push({ msg, action });
      return true;
    },
  };
  try {
    /** @type {any[]} */
    const opened = [];
    G.__openModal = (/** @type {any} */ opts) => { opened.push(opts); };
    P.openTakeModal(itemOf(1));
    const { panel, fields, on } = takePanel();
    opened[0].onSave(panel);
    const more = fields['#pantry-take-more'];
    fields['#pantry-take-amount'].value = '1';
    on['#pantry-take-amount input']();
    assert.equal(more.hidden, true, '1 of 2 l: nothing to say');
    fields['#pantry-take-amount'].value = '5';
    on['#pantry-take-amount input']();
    assert.equal(more.hidden, false);
    assert.equal(more.textContent, 'pantry.takeMoreThanStock', 'a warning, the button stays');
    assert.equal(panel.querySelector('#pantry-take-submit').disabled, false);
    assert.match(fields['#pantry-take-amount-suffix'].textContent, /pantry\.units\.l/, 'the unit follows the number');

    await on['#pantry-take-form submit']({ preventDefault() {} });
    await settled();
    assert.match(toasts.at(-1).msg, /^pantry\.takenAll\{"name":"Milch","quantity":"2 /, 'used up, with what was really taken');
    assert.equal(itemOf(1).quantity, 0);
    await toasts.at(-1).action();
    assert.deepEqual(sent.at(-1), ['/pantry/1/take/undo', { amount: 2 }], 'undo puts back the 2 l that were there, not the 5 asked');
  } finally {
    delete G.__openModal;
    delete G.__closeModal;
    G.window.yuvomi = {};
    __test.expandedProducts.clear();
    resetPantry();
  }
});

test('#1891: an amount the field refuses is said at the field and nothing is sent; a failed take keeps the dialog', async () => {
  takeStage();
  /** @type {string[]} */
  const sent = [];
  /** @type {any[]} */
  const reported = [];
  /** @type {any[]} */
  const toasts = [];
  G.__apiStub = {
    post: async (/** @type {string} */ path) => { sent.push(path); throw Object.assign(new Error('boom'), { status: 500, data: {} }); },
    // A 5xx is an open outcome: the list reads the server again (#3307). Nothing was booked here.
    get: async () => ({ data: P.state.items.map((/** @type {any} */ i) => ({ ...i })), products: P.state.products, locations: P.state.locations, categories: P.state.categories }),
  };
  G.__reportFieldError = (/** @type {any} */ el, /** @type {string} */ msg) => reported.push([el, msg]);
  G.__closeModal = () => true;
  G.window.yuvomi = { showToast: (/** @type {string} */ msg, /** @type {string} */ type) => { toasts.push([msg, type]); return true; } };
  try {
    /** @type {any[]} */
    const opened = [];
    G.__openModal = (/** @type {any} */ opts) => { opened.push(opts); };
    P.openTakeModal(itemOf(1));
    const { panel, fields } = takePanel();
    opened[0].onSave(panel);
    // The markup rules (min, max, required, number) through constraintErrors,
    // also for a value that reads as a number.
    fields['#pantry-take-amount'].value = '30';
    G.__constraintErrors = () => [[fields['#pantry-take-amount'], 'common.fieldMax']];
    await P.submitTake(panel, itemOf(1));
    delete G.__constraintErrors;
    // Nothing the browser checks, but rounded to nothing: still the field.
    fields['#pantry-take-amount'].value = '';
    await P.submitTake(panel, itemOf(1));
    // Not a number in the household's writing, grouped, 0 after rounding, above the cap.
    for (const text of ['abc', '1.000', '0,001', '2000000']) {
      fields['#pantry-take-amount'].value = text;
      await P.submitTake(panel, itemOf(1));
    }
    assert.equal(sent.length, 0, 'nothing sent');
    assert.deepEqual(reported.map(([el, msg]) => [el === fields['#pantry-take-amount'], msg.split('{')[0]]),
      [[true, 'common.fieldMax'], [true, 'common.required'], [true, 'common.fieldNumber'], [true, 'common.fieldNumber'],
        [true, 'common.fieldMin'], [true, 'common.fieldMax']]);

    fields['#pantry-take-amount'].value = '0.5';
    /** @type {any[]} */
    const closed = [];
    await P.submitTake(panel, itemOf(1), undefined, takeHandle(closed));
    assert.deepEqual(sent, ['/pantry/1/take']);
    assert.equal(toasts.at(-1)[1], 'danger');
    assert.deepEqual(closed, [], 'a failed take leaves the dialog open');
    assert.equal(fields['#pantry-take-submit'].disabled, false, 'the dialog can try again');
    assert.equal(itemOf(1).quantity, 2, 'the row keeps what the server has');
  } finally {
    delete G.__openModal;
    delete G.__closeModal;
    delete G.__reportFieldError;
    delete G.__constraintErrors;
    G.window.yuvomi = {};
    __test.expandedProducts.clear();
    resetPantry();
  }
});

test('#1891: the amount is read in the writing of the household, not of the browser: "0,5" in a German household is 0.5', async () => {
  takeStage();
  /** @type {any[]} */
  const sent = [];
  G.__apiStub = {
    post: async (/** @type {string} */ _path, /** @type {any} */ body) => {
      sent.push(body.amount);
      return { data: { data: { ...itemOf(1), quantity: 1 }, taken: body.amount }, replayed: false };
    },
  };
  G.__closeModal = () => true;
  G.window.yuvomi = { showToast: () => true };
  const before = G.__formatLocale;
  try {
    /** @type {any[]} */
    const opened = [];
    G.__openModal = (/** @type {any} */ opts) => { opened.push(opts); };
    for (const [region, text, expected] of /** @type {Array<[string, string, number]>} */ ([
      ['de', '0,5', 0.5], ['de', '0.5', 0.5], ['en-US', '0.5', 0.5], ['en-US', '0,5', 0.5], ['de', '1,25', 1.25],
    ])) {
      G.__formatLocale = region;
      P.openTakeModal(itemOf(1));
      const { panel, on } = takePanel({ '#pantry-take-amount': text });
      opened.at(-1).onSave(panel);
      await on['#pantry-take-form submit']({ preventDefault() {} });
      await settled();
      assert.equal(sent.at(-1), expected, `${region} "${text}"`);
    }
    // A grouped thousand is refused, never read as 1: "1,000" under en-US.
    G.__formatLocale = 'en-US';
    /** @type {string[]} */
    const reported = [];
    G.__reportFieldError = (/** @type {any} */ _el, /** @type {string} */ msg) => reported.push(msg);
    P.openTakeModal(itemOf(1));
    const { panel } = takePanel({ '#pantry-take-amount': '1,000' });
    opened.at(-1).onSave(panel);
    const count = sent.length;
    await P.submitTake(panel, itemOf(1));
    assert.equal(sent.length, count, 'nothing sent');
    assert.equal(reported[0], 'common.fieldNumber');
  } finally {
    G.__formatLocale = before;
    delete G.__openModal;
    delete G.__closeModal;
    delete G.__reportFieldError;
    G.window.yuvomi = {};
    __test.expandedProducts.clear();
    resetPantry();
  }
});

test('#1891: one Idempotency-Key per dialog - kept when the answer never came, new after a clear refusal or for another amount', async () => {
  takeStage();
  /** @type {Array<{ amount: number, key: string }>} */
  const sent = [];
  /** @type {Array<() => any>} */
  const answers = [];
  G.__apiStub = {
    post: async (/** @type {string} */ _path, /** @type {any} */ body, /** @type {any} */ opts) => {
      sent.push({ amount: body.amount, key: opts?.headers?.['Idempotency-Key'] });
      return answers.shift()?.();
    },
    // An open outcome reads the list again (#3307); the stock stays as it is here.
    get: async () => ({ data: P.state.items.map((/** @type {any} */ i) => ({ ...i })), products: P.state.products, locations: P.state.locations, categories: P.state.categories }),
  };
  G.__closeModal = () => true;
  G.window.yuvomi = { showToast: () => true };
  const fail = (/** @type {number} */ status, /** @type {any} */ data = {}) => () => { throw Object.assign(new Error('x'), { status, data }); };
  try {
    /** @type {any[]} */
    const opened = [];
    G.__openModal = (/** @type {any} */ opts) => { opened.push(opts); };
    P.openTakeModal(itemOf(1));
    const { panel, on } = takePanel({ '#pantry-take-amount': '0.5' });
    opened[0].onSave(panel);
    const submit = async () => { await on['#pantry-take-form submit']({ preventDefault() {} }); await settled(); };
    answers.push(fail(0), fail(503), fail(409, { reason: 'idempotency_in_progress' }), fail(400), () => ({ data: { data: { ...itemOf(1), quantity: 1.5 }, taken: 0.5 }, replayed: false }));
    await submit();
    const first = sent[0].key;
    assert.match(first, /^[0-9a-f]{32}$/, 'a key goes with the first take');
    await submit();
    await submit();
    await submit();
    assert.deepEqual(sent.map((s) => s.key), [first, first, first, first],
      'network, 5xx and "still running": the same key, so a take that was booked is not booked again');
    // The 400 was a clear refusal: nothing was booked, a new tap is a new take.
    await submit();
    assert.notEqual(sent[4].key, first);
    assert.equal(sent[4].amount, 0.5);

    // Another amount after an open outcome is another take, with its own key.
    P.openTakeModal(itemOf(1));
    const second = takePanel({ '#pantry-take-amount': '0.5' });
    opened[1].onSave(second.panel);
    answers.push(fail(0), () => ({ data: { data: { ...itemOf(1), quantity: 1 }, taken: 1 }, replayed: false }));
    await second.on['#pantry-take-form submit']({ preventDefault() {} });
    await settled();
    const open = sent[5].key;
    assert.notEqual(open, first, 'a new dialog has a key of its own');
    second.fields['#pantry-take-amount'].value = '1';
    await second.on['#pantry-take-form submit']({ preventDefault() {} });
    await settled();
    assert.notEqual(sent[6].key, open);
  } finally {
    delete G.__openModal;
    delete G.__closeModal;
    G.window.yuvomi = {};
    __test.expandedProducts.clear();
    resetPantry();
  }
});

test('#1891: taking exactly what is there says "used up"; a batch deleted meanwhile closes the dialog and reloads the list', async () => {
  takeStage();
  /** @type {any[]} */
  const toasts = [];
  /** @type {string[]} */
  const calls = [];
  let gone = false;
  G.__apiStub = {
    post: async () => {
      if (gone) throw Object.assign(new Error('gone'), { status: 404, data: { error: 'Item not found.' } });
      return { data: { data: { ...itemOf(1), quantity: 0 }, taken: 2 }, replayed: false };
    },
    get: async (/** @type {string} */ path) => { calls.push(`GET ${path}`); return { data: [], products: [], locations: [], categories: [] }; },
  };
  /** @type {any[]} */
  const closed = [];
  G.window.yuvomi = { showToast: (/** @type {string} */ msg, /** @type {string} */ type) => { toasts.push([msg, type]); return true; } };
  try {
    /** @type {any[]} */
    const opened = [];
    G.__openModal = (/** @type {any} */ opts) => { opened.push(opts); return takeHandle(closed); };
    P.openTakeModal(itemOf(1));
    const { panel, on } = takePanel({ '#pantry-take-amount': '2' });
    opened[0].onSave(panel);
    await on['#pantry-take-form submit']({ preventDefault() {} });
    await settled();
    assert.match(toasts.at(-1)[0], /^pantry\.takenAll\{/, '2 of 2 l: used up, not "2 l taken"');

    gone = true;
    closed.length = 0;
    P.openTakeModal(itemOf(1));
    const second = takePanel({ '#pantry-take-amount': '1' });
    opened[1].onSave(second.panel);
    await second.on['#pantry-take-form submit']({ preventDefault() {} });
    await settled();
    assert.equal(toasts.at(-1)[1], 'danger');
    assert.equal(closed.length, 1, 'the dialog of a batch that is gone closes');
    assert.equal(closed[0].force, true);
    assert.deepEqual(calls, ['GET /pantry'], 'and the list is loaded again');
  } finally {
    delete G.__openModal;
    G.window.yuvomi = {};
    __test.expandedProducts.clear();
    resetPantry();
  }
});

// --------------------------------------------------------
// #1448, step 5: edit, merge and delete a product as a whole
// --------------------------------------------------------

/** The actions zone of a product row, as markup. @param {any} el */
const productActionsOf = (el) => byClass(el, 'pantry-product__actions')[0]?.innerHTML ?? '';

test('#1448/5: the more button of a product row edits, merges (only with a product in the same unit) and deletes', () => {
  groupedPantry();
  const [dairy, household] = __test.productSections(__test.state.items);
  const milk = dairy.products[1];
  const tooth = household.products[0];
  const milkMenu = productActionsOf(__test.productEl(milk));
  assert.match(milkMenu, /row-action row-action--more/, 'the multi-batch row has the more button');
  assert.match(milkMenu, /data-action="edit-product" data-id="10"/);
  assert.match(milkMenu, /data-action="delete-product" data-id="10"/);
  assert.doesNotMatch(milkMenu, /merge-product/, 'no other product in litres: no merge');

  const toothMenu = productActionsOf(__test.emptyProductEl(tooth));
  assert.match(toothMenu, /data-action="edit-product" data-id="13"/);
  assert.match(toothMenu, /data-action="merge-product" data-id="13"/, 'Butter is in pieces too');
  assert.match(toothMenu, /data-action="delete-product" data-id="13"/);

  const target = (/** @type {number} */ id) => __test.state.products.find((/** @type {any} */ p) => p.id === id);
  assert.deepEqual(__test.mergeTargets(target(13)).map((/** @type {any} */ p) => p.id), [12], 'same unit, not itself');
  assert.deepEqual(__test.mergeTargets(target(10)), []);
  __test.pendingProductDeletes.add(12);
  try {
    assert.deepEqual(__test.mergeTargets(target(13)), [], 'a product in its undo window is no target');
  } finally {
    __test.pendingProductDeletes.clear();
  }

  setPermissions({ admin: false, modules: { pantry: 'read', shopping: 'write' }, widgets: {}, capabilities: {} });
  try {
    assert.doesNotMatch(productActionsOf(__test.productEl(milk)), /row-action--more/, 'read: no menu');
    __test.onListClick({ target: { closest: () => ({ dataset: { action: 'edit-product', id: '10' } }) } });
    __test.onListClick({ target: { closest: () => ({ dataset: { action: 'delete-product', id: '10' } }) } });
    assert.equal(__test.pendingProductDeletes.size, 0, 'the click handler refuses them at read too');
  } finally {
    clearPermissions();
  }
});

test('#1448/5: deleting a product with batches asks with the count; the batches leave the list in the undo window, the commit sends the count', async () => {
  groupedPantry();
  const page = pageStub();
  const g = /** @type {any} */ (globalThis);
  let pending = /** @type {any} */ (null);
  /** @type {string[]} */
  const asked = [];
  /** @type {string[]} */
  const deleted = [];
  let confirm = false;
  let reloaded = 0;
  g.__undoStub = (/** @type {any} */ opts) => { pending = opts; };
  g.__confirmOverModal = (/** @type {string} */ prompt, /** @type {any} */ opts) => { asked.push(`${prompt} | ${opts.confirmLabel} ${opts.danger} ${opts.detail}`); return confirm; };
  const apiStub = {
    delete: async (/** @type {string} */ path) => { deleted.push(path); },
    get: async () => { reloaded += 1; return { data: __test.state.items, products: __test.state.products, locations: LOCS, categories: CATS }; },
  };
  g.__apiStub = apiStub;
  const yuvomi = G.window.yuvomi;
  let toast = /** @type {any} */ (null);
  G.window.yuvomi = { showToast(/** @type {string} */ message, /** @type {string} */ tone) { toast = { message, tone }; } };
  const milk = () => __test.state.products.find((/** @type {any} */ p) => p.id === 10);
  try {
    // Asked first, naming the product and its batches; "Cancel" leaves all as it is.
    await __test.deleteProduct(milk());
    assert.deepEqual(asked, ['pantry.deleteProductConfirm{"name":"Milch","count":2} | common.delete true pantry.deleteProductDetail']);
    assert.equal(pending === null, true, 'cancelled: no undo window');
    assert.equal(__test.pendingProductDeletes.size + __test.pendingDeletes.size, 0);

    confirm = true;
    await __test.deleteProduct(milk());
    assert.equal(pending.message, 'pantry.productDeletedWithBatches{"name":"Milch","count":2}', 'the toast names the batches that go');
    assert.ok(__test.pendingProductDeletes.has(10));
    assert.deepEqual([...__test.pendingDeletes].sort(), [1, 2], 'its batches are in the window too');
    assert.equal(productNames().includes('Milch'), false, 'a redraw in the window does not bring it back');
    assert.equal(__test.visibleItems().some((/** @type {any} */ i) => i.product_id === 10), false, "the filters count without them");
    assert.equal(__test.filterCounts().low, 1, 'and "Running low" without the product, which has no stock left in the window (#3815)');
    assert.deepEqual(deleted, [], 'nothing sent yet');

    pending.restore();
    assert.equal(__test.pendingProductDeletes.size + __test.pendingDeletes.size, 0, 'undo gives everything back');
    assert.ok(productNames().includes('Milch'));

    // The window runs out: the commit says how many batches were confirmed.
    await __test.deleteProduct(milk());
    await pending.commit({ keepalive: false });
    assert.deepEqual(deleted, ['/pantry/products/10?batches=2']);
    assert.equal(__test.state.products.some((/** @type {any} */ p) => p.id === 10), false);
    assert.equal(__test.state.items.some((/** @type {any} */ i) => i.product_id === 10), false, 'its batches leave the state');
    assert.equal(__test.pendingProductDeletes.size + __test.pendingDeletes.size, 0);
    assert.ok(byClass(page.list, 'pantry-product__toggle').length > 0, 'the rest of the list is drawn');

    // A batch booked meanwhile: the server refuses, the page says why and reloads.
    groupedPantry();
    pageStub();
    g.__apiStub = apiStub;
    await __test.deleteProduct(milk());
    pending.restore(Object.assign(new Error('changed'), { status: 409, data: { reason: 'pantry_product_batches_changed', count: 3 } }));
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(toast, { message: 'pantry.errorProductBatchesChanged', tone: 'danger' });
    assert.equal(reloaded, 1);
    assert.equal(__test.pendingProductDeletes.size + __test.pendingDeletes.size, 0);

    // Counter-check: a product without batches is not asked about (#2085).
    asked.length = 0;
    await __test.deleteProduct(__test.state.products.find((/** @type {any} */ p) => p.id === 13));
    assert.deepEqual(asked, []);
    assert.equal(pending.message, 'pantry.deleted');
    pending.restore();
  } finally {
    G.window.yuvomi = yuvomi;
    __test.pendingDeletes.clear();
    __test.pendingProductDeletes.clear();
    delete g.__undoStub;
    delete g.__confirmOverModal;
  }
});

/** A product dialog panel of plain fields, filled by its onSave. */
function productPanel() {
  /** @type {Record<string, any>} */
  const fields = {};
  /** @type {Record<string, Function>} */
  const on = {};
  const panel = {
    fields,
    on,
    querySelector: (/** @type {string} */ sel) => {
      fields[sel] ??= {
        value: '', dataset: {}, disabled: false,
        addEventListener: (/** @type {string} */ type, /** @type {Function} */ fn) => { on[`${sel} ${type}`] = fn; },
      };
      return fields[sel];
    },
  };
  return panel;
}

test('#1448/5: the product dialog sends only what changed; a name and unit another product has offers the merge over the dialog', async () => {
  groupedPantry();
  pageStub();
  const g = /** @type {any} */ (globalThis);
  /** @type {any[]} */
  const opened = [];
  /** @type {any[]} */
  const closed = [];
  g.__openModal = (/** @type {any} */ opts) => {
    opened.push(opts);
    return { signal: new AbortController().signal, isOpen: () => true, close: async (/** @type {any} */ o) => { closed.push(o); return true; } };
  };
  /** @type {any[]} */
  const sent = [];
  let refuse = /** @type {any} */ (null);
  g.__apiStub = {
    patch: async (/** @type {string} */ path, /** @type {any} */ body) => {
      sent.push(['PATCH', path, body]);
      if (refuse) throw refuse;
      return { data: {} };
    },
    post: async (/** @type {string} */ path, /** @type {any} */ body) => { sent.push(['POST', path, body]); return { data: {}, batches: 2, matches: 0 }; },
    get: async () => ({ data: __test.state.items, products: __test.state.products, locations: LOCS, categories: CATS }),
  };
  /** @type {string[]} */
  const asked = [];
  let merge = false;
  g.__confirmOverModal = (/** @type {string} */ prompt, /** @type {any} */ opts) => { asked.push(`${prompt} | ${opts.confirmLabel}`); return merge; };
  const yuvomi = G.window.yuvomi;
  /** @type {any[]} */
  const toasts = [];
  G.window.yuvomi = { showToast: (/** @type {string} */ msg, /** @type {string} */ tone) => { toasts.push([msg, tone]); } };
  const passata = __test.state.products.find((/** @type {any} */ p) => p.id === 11);
  try {
    __test.openProductModal(passata);
    const panel = productPanel();
    opened[0].onSave(panel);
    assert.equal(panel.fields['#pantry-product-name'].value, 'Passata');
    assert.equal(panel.fields['#pantry-product-unit'].value, 'can');
    assert.equal(panel.fields['#pantry-product-category'].value, 'Sonstiges');
    assert.equal(panel.fields['#pantry-product-min'].value, '', 'no minimum: the field is empty');
    assert.equal(typeof panel.on['#pantry-product-form submit'], 'function');

    // Unchanged: nothing is sent, the dialog closes.
    await __test.saveProduct(panel, passata, { close: async (/** @type {any} */ o) => { closed.push(o); } });
    assert.deepEqual(sent, []);
    assert.equal(closed.length, 1);

    // Only the category: the name is not written to every batch.
    panel.fields['#pantry-product-category'].value = 'Haushalt';
    await __test.saveProduct(panel, passata, null);
    assert.deepEqual(sent.at(-1), ['PATCH', '/pantry/products/11', { category: 'Haushalt' }]);
    assert.deepEqual(toasts.at(-1), ['pantry.productUpdated', 'success']);

    // A minimum in the writing of the household, and a wrong one said at the field.
    panel.fields['#pantry-product-category'].value = 'Sonstiges';
    panel.fields['#pantry-product-min'].value = '2';
    await __test.saveProduct(panel, passata, null);
    assert.deepEqual(/** @type {any} */ (sent.at(-1))[2], { min_quantity: 2 });
    const before = sent.length;
    /** @type {any[]} */
    const reported = [];
    g.__reportFieldError = (/** @type {any} */ field, /** @type {string} */ msg) => { reported.push([field, msg]); };
    panel.fields['#pantry-product-min'].value = 'abc';
    await __test.saveProduct(panel, passata, null);
    assert.equal(sent.length, before, 'nothing sent');
    assert.deepEqual(reported, [[panel.fields['#pantry-product-min'], 'common.fieldNumber']]);
    panel.fields['#pantry-product-min'].value = '';

    // A minimum of a thousand and more is filled in the way the field is read
    // back: a rename saves, and sends the name alone.
    for (const [min, shown] of [[1500, '1500'], [2500.5, '2500,5'], [1_000_000, '1000000']]) {
      const flour = { ...passata, min_quantity: min };
      __test.openProductModal(flour);
      opened.at(-1).onSave(panel);
      assert.equal(panel.fields['#pantry-product-min'].value, shown);
      panel.fields['#pantry-product-name'].value = 'Mehl';
      reported.length = 0;
      await __test.saveProduct(panel, flour, null);
      assert.deepEqual(reported, [], `minimum ${min}`);
      assert.deepEqual(sent.at(-1), ['PATCH', '/pantry/products/11', { name: 'Mehl' }]);
    }
    __test.openProductModal(passata);
    opened.at(-1).onSave(panel);

    // The name AND the unit of Milch: a merge keeps the units, so none is
    // offered (the server would refuse it); the clash is said at the name.
    const milk = __test.state.products.find((/** @type {any} */ p) => p.id === 10);
    refuse = Object.assign(new Error('exists'), { status: 409, data: { reason: 'pantry_product_exists', data: { ...milk } } });
    panel.fields['#pantry-product-name'].value = 'milch';
    panel.fields['#pantry-product-unit'].value = 'l';
    closed.length = 0;
    reported.length = 0;
    await __test.saveProduct(panel, passata, { close: async (/** @type {any} */ o) => { closed.push(o); } });
    assert.deepEqual(sent.at(-1), ['PATCH', '/pantry/products/11', { name: 'milch', unit: 'l' }]);
    assert.deepEqual(asked, [], 'no merge offered across units');
    assert.deepEqual(reported, [[panel.fields['#pantry-product-name'], 'pantry.errorProductExists']]);
    assert.equal(sent.filter((/** @type {any[]} */ [m]) => m === 'POST').length, 0);
    assert.equal(closed.length, 0, 'the dialog stays with what was typed');
    assert.equal(panel.fields['#pantry-product-save'].disabled, false);

    // Another refusal is said as one, without a merge.
    refuse = Object.assign(new Error('nope'), { status: 404, data: { error: 'Product not found.' } });
    panel.fields['#pantry-product-name'].value = 'Tomaten';
    panel.fields['#pantry-product-unit'].value = 'can';
    asked.length = 0;
    await __test.saveProduct(panel, passata, null);
    assert.deepEqual(asked, []);
    assert.equal(toasts.at(-1)[1], 'danger');
  } finally {
    G.window.yuvomi = yuvomi;
    delete g.__openModal;
    delete g.__confirmOverModal;
    delete g.__reportFieldError;
  }
});

test('#1448/5: a rename onto a product in the same unit offers the merge over the dialog; not into one in its undo window', async () => {
  groupedPantry();
  pageStub();
  const g = /** @type {any} */ (globalThis);
  /** @type {any[]} */
  const opened = [];
  g.__openModal = (/** @type {any} */ opts) => { opened.push(opts); return { signal: new AbortController().signal, isOpen: () => true, close: async () => true }; };
  /** @type {any[]} */
  const sent = [];
  const butter = __test.state.products.find((/** @type {any} */ p) => p.id === 12);
  g.__apiStub = {
    patch: async (/** @type {string} */ path, /** @type {any} */ body) => {
      sent.push(['PATCH', path, body]);
      throw Object.assign(new Error('exists'), { status: 409, data: { reason: 'pantry_product_exists', data: { ...butter } } });
    },
    post: async (/** @type {string} */ path, /** @type {any} */ body) => { sent.push(['POST', path, body]); return { data: {}, batches: 0, matches: 0 }; },
    get: async () => ({ data: __test.state.items, products: __test.state.products, locations: LOCS, categories: CATS }),
  };
  /** @type {string[]} */
  const asked = [];
  let merge = false;
  g.__confirmOverModal = (/** @type {string} */ prompt, /** @type {any} */ opts) => { asked.push(`${prompt} | ${opts.confirmLabel} | ${opts.detail}`); return merge; };
  /** @type {any[]} */
  const reported = [];
  g.__reportFieldError = (/** @type {any} */ field, /** @type {string} */ msg) => { reported.push([field, msg]); };
  const yuvomi = G.window.yuvomi;
  /** @type {any[]} */
  const toasts = [];
  G.window.yuvomi = { showToast: (/** @type {string} */ msg, /** @type {string} */ tone) => { toasts.push([msg, tone]); } };
  const tooth = __test.state.products.find((/** @type {any} */ p) => p.id === 13);
  /** @type {any[]} */
  const closed = [];
  const handle = { close: async (/** @type {any} */ o) => { closed.push(o); } };
  try {
    __test.openProductModal(tooth);
    const panel = productPanel();
    opened[0].onSave(panel);
    panel.fields['#pantry-product-name'].value = 'butter';

    // "Cancel" gives the dialog back with what was typed.
    await __test.saveProduct(panel, tooth, handle);
    assert.deepEqual(sent, [['PATCH', '/pantry/products/13', { name: 'butter' }]]);
    assert.deepEqual(asked, ['pantry.productExistsMerge{"name":"Zahnpasta","target":"Butter"} | pantry.mergeAction | pantry.mergeHint{"name":"Zahnpasta"}']);
    assert.equal(closed.length, 0);
    assert.equal(panel.fields['#pantry-product-save'].disabled, false);

    // Confirmed: merged into Butter, and the dialog of the product that is gone closes.
    merge = true;
    await __test.saveProduct(panel, tooth, handle);
    assert.deepEqual(sent.at(-1), ['POST', '/pantry/products/13/merge', { into: 12 }]);
    assert.deepEqual(toasts.at(-1), ['pantry.merged{"name":"Zahnpasta","target":"Butter"}', 'success']);
    assert.deepEqual(closed, [{ force: true }]);

    // Butter in its own undo window: no merge into it, the clash is said at the name.
    asked.length = 0;
    sent.length = 0;
    __test.pendingProductDeletes.add(12);
    await __test.saveProduct(panel, tooth, handle);
    assert.deepEqual(asked, []);
    assert.deepEqual(sent.map(([m]) => m), ['PATCH'], 'no merge sent');
    assert.deepEqual(reported, [[panel.fields['#pantry-product-name'], 'pantry.errorProductExists']]);
  } finally {
    __test.pendingProductDeletes.clear();
    G.window.yuvomi = yuvomi;
    delete g.__openModal;
    delete g.__confirmOverModal;
    delete g.__reportFieldError;
  }
});

test('#1448/5: deleting a product while one of its batches is in its own undo window asks, sends and releases only the others', async () => {
  groupedPantry();
  pageStub();
  const g = /** @type {any} */ (globalThis);
  /** @type {any[]} */
  const windows = [];
  /** @type {string[]} */
  const asked = [];
  /** @type {string[]} */
  const deleted = [];
  g.__undoStub = (/** @type {any} */ opts) => { windows.push(opts); };
  g.__confirmOverModal = (/** @type {string} */ prompt) => { asked.push(prompt); return true; };
  g.__apiStub = { delete: async (/** @type {string} */ path) => { deleted.push(path); } };
  // Passata has three batches here: one more in the Speisekammer.
  __test.state.items.push(batch(6, 11, { name: 'Passata', unit: 'can', quantity: 1, location_id: 1, location_name: 'Garage' }));
  const passata = __test.state.products.find((/** @type {any} */ p) => p.id === 11);
  try {
    // The batch 3 is swiped away first; its window is open.
    __test.wirePantrySwipe(makeNode()).trailing.run({ dataset: { swipeId: '3' } });
    assert.ok(__test.pendingDeletes.has(3));
    const [batchWindow] = windows;

    await __test.deleteProduct(passata);
    assert.deepEqual(asked, ['pantry.deleteProductConfirm{"name":"Passata","count":2}'], 'the batch already gone is not counted');
    const productWindow = windows.at(-1);
    assert.equal(productWindow.message, 'pantry.productDeletedWithBatches{"name":"Passata","count":2}');
    assert.deepEqual([...__test.pendingDeletes].sort(), [3, 4, 6]);

    // Undo of the product releases its two batches, not the one in its own window.
    productWindow.restore();
    assert.deepEqual([...__test.pendingDeletes], [3], 'the swiped batch stays in its window');
    assert.equal(__test.pendingProductDeletes.size, 0);

    // Again, and both windows run out: the batch first, then the product with the two left.
    await __test.deleteProduct(passata);
    await batchWindow.commit({ keepalive: false });
    await windows.at(-1).commit({ keepalive: false });
    assert.deepEqual(deleted, ['/pantry/3', '/pantry/products/11?batches=2']);
  } finally {
    __test.pendingDeletes.clear();
    __test.pendingProductDeletes.clear();
    delete g.__undoStub;
    delete g.__confirmOverModal;
  }
});

test('#1448/5: the merge dialog offers the products in the same unit; a refusal says why and reloads the list', async () => {
  groupedPantry();
  pageStub();
  const g = /** @type {any} */ (globalThis);
  /** @type {any[]} */
  const opened = [];
  g.__openModal = (/** @type {any} */ opts) => { opened.push(opts); return { signal: new AbortController().signal, isOpen: () => true, close: async () => true }; };
  /** @type {any[]} */
  const sent = [];
  let reloads = 0;
  let refuse = /** @type {any} */ (null);
  g.__apiStub = {
    post: async (/** @type {string} */ path, /** @type {any} */ body) => { sent.push([path, body]); if (refuse) throw refuse; return { data: {}, batches: 0, matches: 0 }; },
    get: async () => { reloads += 1; return { data: __test.state.items, products: __test.state.products, locations: LOCS, categories: CATS }; },
  };
  const yuvomi = G.window.yuvomi;
  /** @type {any[]} */
  const toasts = [];
  G.window.yuvomi = { showToast: (/** @type {string} */ msg, /** @type {string} */ tone) => { toasts.push([msg, tone]); } };
  const product = (/** @type {number} */ id) => __test.state.products.find((/** @type {any} */ p) => p.id === id);
  try {
    __test.openMergeModal(product(10));
    assert.equal(opened.length, 0, 'no product in litres to merge into: no dialog');

    __test.openMergeModal(product(13));
    assert.equal(opened.length, 1);
    assert.equal(opened[0].title, 'pantry.mergeTitle{"name":"Zahnpasta"}');
    const panel = productPanel();
    opened[0].onSave(panel);
    panel.querySelector('#pantry-merge-target').value = '12';
    await panel.on['#pantry-merge-form submit']({ preventDefault() {} });
    assert.deepEqual(sent, [['/pantry/products/13/merge', { into: 12 }]]);
    assert.deepEqual(toasts.at(-1), ['pantry.merged{"name":"Zahnpasta","target":"Butter"}', 'success']);

    // Another unit meanwhile: the sentence of the app, and the list as the server has it.
    refuse = Object.assign(new Error('unit'), { status: 409, data: { reason: 'pantry_product_unit_mismatch' } });
    const loadsBefore = reloads;
    assert.equal(await __test.mergeProducts(product(13), product(12)), false);
    await settled();
    assert.deepEqual(toasts.at(-1), ['pantry.errorProductUnitMismatch', 'danger']);
    assert.equal(reloads, loadsBefore + 1);
  } finally {
    G.window.yuvomi = yuvomi;
    delete g.__openModal;
  }
});
